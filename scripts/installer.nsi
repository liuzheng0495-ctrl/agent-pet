Unicode True
ManifestDPIAware true
RequestExecutionLevel user

!include "MUI2.nsh"

!define APP_NAME "AgentPet 桌宠助手"
!define APP_EXE "AgentPet.exe"
!define APP_VERSION "1.0.0"
!define APP_PUBLISHER "AgentPet"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentPet"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "..\dist-release\AgentPet-Setup-${APP_VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\AgentPet"
InstallDirRegKey HKCU "Software\AgentPet" "InstallLocation"
SetCompressor zlib

!define MUI_ICON "..\resources\icon.ico"
!define MUI_UNICON "..\resources\icon.ico"
!define MUI_ABORTWARNING

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 ${APP_NAME}"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "MainSection" SEC01
  nsExec::ExecToStack 'taskkill /F /IM "${APP_EXE}"'
  nsExec::ExecToStack 'taskkill /F /IM "pet-win32.exe"'

  SetOutPath "$INSTDIR"
  File /r "..\dist-release\win-unpacked\*.*"

  WriteRegStr HKCU "Software\AgentPet" "InstallLocation" "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$SMPROGRAMS\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::ExecToStack 'taskkill /F /IM "${APP_EXE}"'
  nsExec::ExecToStack 'taskkill /F /IM "pet-win32.exe"'

  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}.lnk"

  RMDir /r "$INSTDIR"

  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\AgentPet"
SectionEnd
