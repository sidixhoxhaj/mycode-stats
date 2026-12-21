; Installer hooks (Tauri NSIS). Token Usage replaces MyCode Stats, the app's old name (ADR 0025).
; Untested on a real Windows machine before the first release under the new name: test an update
; from 1.0.x and a fresh install.

!macro NSIS_HOOK_POSTINSTALL
  ; Open at login: point the old entry at the new app, then drop the old one.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MyCode Stats"
  ${If} $0 != ""
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}" '"$INSTDIR\${MAINBINARYNAME}.exe" --hidden'
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MyCode Stats"
  ${EndIf}
  ; Remove the old app quietly, so there aren't two. Its data stays (the silent uninstall doesn't
  ; delete app data); Token Usage copies it on its first start.
  ReadRegStr $1 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MyCode Stats" "UninstallString"
  ${If} $1 != ""
    ExecWait '$1 /S'
  ${EndIf}
!macroend
