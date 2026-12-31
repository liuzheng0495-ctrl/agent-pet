import AdmZip from 'adm-zip';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { InstalledPetInfo, PetManifest } from '../shared/types';

function sanitizeId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `pet-${Date.now()}`;
}

/**
 * Reads WebP or PNG dimensions directly from file header bytes without native image dependencies,
 * allowing automatic V1 (8x9) vs V2 (8x11) vs standalone image detection.
 */
export function probeImageDimensions(filePath: string): { width: number; height: number } | null {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 30) return null;

    // PNG signature: 89 50 4E 47 0D 0A 1A 0A
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
      };
    }

    // GIF signature: GIF87a / GIF89a
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
      return {
        width: buf.readUInt16LE(6),
        height: buf.readUInt16LE(8),
      };
    }

    // WebP signature: RIFF....WEBP
    if (
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP'
    ) {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X' && buf.length >= 30) {
        const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return { width: w, height: h };
      }
      if (chunk === 'VP8L' && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        const w = (bits & 0x3fff) + 1;
        const h = ((bits >> 14) & 0x3fff) + 1;
        return { width: w, height: h };
      }
      if (chunk === 'VP8 ' && buf.length >= 30) {
        const w = buf.readUInt16LE(26) & 0x3fff;
        const h = buf.readUInt16LE(28) & 0x3fff;
        return { width: w, height: h };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function classifyImageAtlas(filePath: string): {
  isAtlas: boolean;
  version: 1 | 2;
} {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.gif') {
    return { isAtlas: false, version: 1 };
  }
  const dims = probeImageDimensions(filePath);
  if (!dims || dims.width < 400 || dims.height < 400) {
    return { isAtlas: false, version: 1 };
  }
  const ratio = dims.height / dims.width;
  // V1 (1536x1872) ratio = 1.21875; V2 (1536x2288) ratio = 1.48958
  if (Math.abs(ratio - 2288 / 1536) < 0.08) {
    return { isAtlas: true, version: 2 };
  }
  if (Math.abs(ratio - 1872 / 1536) < 0.08) {
    return { isAtlas: true, version: 1 };
  }
  return { isAtlas: false, version: 1 };
}

export class PetManager {
  constructor(
    private readonly builtinPetsRoot: string,
    private readonly userPetsRoot: string,
    private readonly codexPetsRoot: string = path.join(os.homedir(), '.codex', 'pets'),
  ) {
    fs.mkdirSync(this.userPetsRoot, { recursive: true });
  }

  public listPets(): InstalledPetInfo[] {
    const map = new Map<string, InstalledPetInfo>();

    // 1. Built-in pets (Mo Zhu is always guaranteed present)
    for (const pet of this.scanDirectory(this.builtinPetsRoot, 'builtin')) {
      map.set(pet.id, pet);
    }

    // 2. Auto-discovered local Codex pets (~/.codex/pets/*)
    for (const pet of this.scanDirectory(this.codexPetsRoot, 'codex-local')) {
      if (!map.has(pet.id)) {
        map.set(pet.id, pet);
      } else {
        const aliased = { ...pet, id: `codex-${pet.id}`, displayName: `${pet.displayName} (Codex)` };
        map.set(aliased.id, aliased);
      }
    }

    // 3. User-imported .petpack / .zip / custom pets (can override non-builtin IDs)
    for (const pet of this.scanDirectory(this.userPetsRoot, 'imported')) {
      if (pet.id === 'mozhu' && map.get('mozhu')?.sourceKind === 'builtin') {
        const customMozhu = { ...pet, id: 'mozhu-custom', displayName: `${pet.displayName} (自定义)` };
        map.set(customMozhu.id, customMozhu);
      } else {
        map.set(pet.id, pet);
      }
    }

    return Array.from(map.values());
  }

  public getPetOrDefault(petId: string): InstalledPetInfo {
    const all = this.listPets();
    return all.find((p) => p.id === petId) || all.find((p) => p.id === 'mozhu') || all[0];
  }

  private scanDirectory(
    rootDir: string,
    sourceKind: InstalledPetInfo['sourceKind'],
  ): InstalledPetInfo[] {
    if (!fs.existsSync(rootDir)) return [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const result: InstalledPetInfo[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const petDir = path.join(rootDir, entry.name);
      const loaded = this.loadPetFromDir(petDir, entry.name, sourceKind);
      if (loaded) {
        result.push(loaded);
      }
    }
    return result;
  }

  private loadPetFromDir(
    petDir: string,
    fallbackId: string,
    sourceKind: InstalledPetInfo['sourceKind'],
  ): InstalledPetInfo | null {
    const manifestPath = path.join(petDir, 'pet.json');
    const petpackPath = path.join(petDir, 'petpack.json');
    if (!fs.existsSync(manifestPath)) {
      return null;
    }

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as PetManifest;
      let packMeta: Record<string, any> = {};
      if (fs.existsSync(petpackPath)) {
        try {
          packMeta = JSON.parse(fs.readFileSync(petpackPath, 'utf-8'));
        } catch {
          // ignore
        }
      }

      const relSprite = manifest.spritesheetPath || 'spritesheet.webp';
      const safeSprite = path.basename(relSprite); // Prevent parent path traversal
      const spriteFull = path.join(petDir, safeSprite);
      if (!fs.existsSync(spriteFull)) {
        return null;
      }

      let version: 1 | 2 = manifest.spriteVersionNumber === 2 ? 2 : 1;
      if (!manifest.spriteVersionNumber && !manifest.customSingleImage) {
        const detected = classifyImageAtlas(spriteFull);
        if (detected.isAtlas) {
          version = detected.version;
        }
      }

      const anchor = manifest.gazeAnchor;
      const gazeAnchor =
        anchor &&
        typeof anchor.x === 'number' &&
        typeof anchor.y === 'number' &&
        anchor.x >= 0 &&
        anchor.x <= 1 &&
        anchor.y >= 0 &&
        anchor.y <= 1
          ? { x: anchor.x, y: anchor.y }
          : { x: 0.5, y: 0.45 };

      return {
        id: sanitizeId(manifest.id || packMeta.id || fallbackId),
        displayName: String(manifest.displayName || packMeta.displayName || fallbackId).slice(0, 40),
        description: String(manifest.description || packMeta.description || ''),
        sourceKind,
        version,
        customSingleImage: Boolean(manifest.customSingleImage),
        gazeAnchor,
        spritesheetUrl: pathToFileURL(spriteFull).toString(),
        dirPath: petDir,
      };
    } catch {
      return null;
    }
  }

  /**
   * Imports a .petpack, .zip, directory, or standalone spritesheet / GIF / PNG / WebP image.
   */
  public importPetFromPath(inputPath: string, customName?: string): InstalledPetInfo {
    const stat = fs.statSync(inputPath);

    if (stat.isDirectory()) {
      return this.importFromFolder(inputPath, customName);
    }

    const lower = inputPath.toLowerCase();
    if (lower.endsWith('.petpack') || lower.endsWith('.zip')) {
      return this.importFromZipArchive(inputPath, customName);
    }

    if (
      lower.endsWith('.webp') ||
      lower.endsWith('.png') ||
      lower.endsWith('.gif') ||
      lower.endsWith('.svg')
    ) {
      return this.importFromImageFile(inputPath, customName);
    }

    throw new Error('不支持的文件格式，请选择 .petpack、.zip、宠物文件夹或 WebP/PNG/GIF 图片');
  }

  private importFromZipArchive(zipPath: string, customName?: string): InstalledPetInfo {
    const zip = new AdmZip(zipPath);
    const entries = zip.getEntries().filter((e) => !e.isDirectory);
    if (entries.length === 0 || entries.length > 100) {
      throw new Error('压缩包内容无效或文件数量超出安全限制');
    }

    // Find where pet.json lives (root or single top-level folder)
    const petJsonEntry = entries.find(
      (e) => path.posix.basename(e.entryName) === 'pet.json',
    );
    if (!petJsonEntry) {
      // Check if archive contains a single spritesheet.webp without pet.json
      const sheetOnly = entries.find((e) =>
        /\.(webp|png|gif|svg)$/i.test(e.entryName),
      );
      if (!sheetOnly) {
        throw new Error('宠物包内未找到 pet.json 或可用图集');
      }
      const stagingImg = path.join(os.tmpdir(), `mozhu-import-${Date.now()}-${path.posix.basename(sheetOnly.entryName)}`);
      fs.writeFileSync(stagingImg, sheetOnly.getData());
      try {
        return this.importFromImageFile(
          stagingImg,
          customName || path.basename(zipPath, path.extname(zipPath)),
        );
      } finally {
        fs.rmSync(stagingImg, { force: true });
      }
    }

    const prefixDir = path.posix.dirname(petJsonEntry.entryName);
    const rawManifest = JSON.parse(petJsonEntry.getData().toString('utf-8')) as PetManifest;
    const baseName = path.basename(zipPath).replace(/\.(codex-pet\.zip|petpack|zip)$/i, '');
    const id = sanitizeId(rawManifest.id || baseName);

    const targetDir = path.join(this.userPetsRoot, id);
    const tempDir = `${targetDir}.staging-${Date.now()}`;
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.mkdirSync(tempDir, { recursive: true });

    try {
      let totalBytes = 0;
      for (const entry of entries) {
        const norm = entry.entryName.replace(/\\/g, '/');
        if (norm.includes('..') || norm.startsWith('/')) {
          throw new Error('检测到不安全的压缩包路径');
        }
        const rel =
          prefixDir && prefixDir !== '.' && norm.startsWith(`${prefixDir}/`)
            ? norm.slice(prefixDir.length + 1)
            : norm;
        if (!rel || rel.includes('/')) {
          // Only extract top-level pet files (pet.json, petpack.json, spritesheet.webp/svg)
          continue;
        }
        const data = entry.getData();
        totalBytes += data.length;
        if (totalBytes > 40 * 1024 * 1024) {
          throw new Error('宠物包解压体积超过 40MB 限制');
        }
        fs.writeFileSync(path.join(tempDir, rel), data);
      }

      if (customName && customName.trim()) {
        const pPath = path.join(tempDir, 'pet.json');
        const m = JSON.parse(fs.readFileSync(pPath, 'utf-8'));
        m.displayName = customName.trim();
        fs.writeFileSync(pPath, JSON.stringify(m, null, 2), 'utf-8');
      }

      const validated = this.loadPetFromDir(tempDir, id, 'imported');
      if (!validated) {
        throw new Error('宠物包校验失败：缺少有效的图集文件');
      }

      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.renameSync(tempDir, targetDir);
      const finalPet = this.loadPetFromDir(targetDir, id, 'imported');
      if (!finalPet) {
        throw new Error('导入宠物包后读取失败');
      }
      return finalPet;
    } catch (err) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      throw err;
    }
  }

  private importFromFolder(folderPath: string, customName?: string): InstalledPetInfo {
    const manifestPath = path.join(folderPath, 'pet.json');
    if (!fs.existsSync(manifestPath)) {
      // Look for spritesheet.webp inside the folder
      const candidate = ['spritesheet.webp', 'spritesheet.png', 'spritesheet.svg']
        .map((f) => path.join(folderPath, f))
        .find((full) => fs.existsSync(full));
      if (candidate) {
        return this.importFromImageFile(candidate, customName || path.basename(folderPath));
      }
      throw new Error('所选文件夹内未找到 pet.json 或 spritesheet.webp');
    }

    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as PetManifest;
    const id = sanitizeId(raw.id || path.basename(folderPath));
    const targetDir = path.join(this.userPetsRoot, id);
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.mkdirSync(targetDir, { recursive: true });

    for (const file of fs.readdirSync(folderPath)) {
      const srcFile = path.join(folderPath, file);
      if (fs.statSync(srcFile).isFile()) {
        fs.copyFileSync(srcFile, path.join(targetDir, file));
      }
    }

    if (customName && customName.trim()) {
      const m = JSON.parse(fs.readFileSync(path.join(targetDir, 'pet.json'), 'utf-8'));
      m.displayName = customName.trim();
      fs.writeFileSync(path.join(targetDir, 'pet.json'), JSON.stringify(m, null, 2), 'utf-8');
    }

    const loaded = this.loadPetFromDir(targetDir, id, 'imported');
    if (!loaded) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      throw new Error('所选宠物文件夹缺少对应的图集文件');
    }
    return loaded;
  }

  private importFromImageFile(imgPath: string, customName?: string): InstalledPetInfo {
    const ext = path.extname(imgPath).toLowerCase();
    const baseName = customName?.trim() || path.basename(imgPath, ext);
    const id = sanitizeId(baseName === 'spritesheet' ? `pet-${Date.now()}` : baseName);
    const targetDir = path.join(this.userPetsRoot, id);

    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.mkdirSync(targetDir, { recursive: true });

    const targetSpriteName = `spritesheet${ext}`;
    const targetSpriteFull = path.join(targetDir, targetSpriteName);
    fs.copyFileSync(imgPath, targetSpriteFull);

    const detected = classifyImageAtlas(targetSpriteFull);
    const manifest: PetManifest = {
      id,
      displayName: baseName,
      description: detected.isAtlas
        ? `自定义导入 Codex V${detected.version} 动作图集`
        : '自定义导入形象',
      spritesheetPath: targetSpriteName,
      spriteVersionNumber: detected.version,
      customSingleImage: !detected.isAtlas,
      gazeAnchor: { x: 0.5, y: 0.45 },
    };

    fs.writeFileSync(
      path.join(targetDir, 'pet.json'),
      JSON.stringify(manifest, null, 2),
      'utf-8',
    );

    const loaded = this.loadPetFromDir(targetDir, id, 'imported');
    if (!loaded) {
      throw new Error('图片形象导入失败');
    }
    return loaded;
  }

  public removeImportedPet(petId: string): boolean {
    const all = this.listPets();
    const target = all.find((p) => p.id === petId);
    if (!target || target.sourceKind !== 'imported') {
      return false;
    }
    fs.rmSync(target.dirPath, { recursive: true, force: true });
    return true;
  }
}
