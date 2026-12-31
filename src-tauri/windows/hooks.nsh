!define MUI_HEADERIMAGE_RIGHT

!macro NSIS_HOOK_POSTINSTALL
  ; Silent, passive and updater installs must never open a prompt or a browser.
  IfSilent endurance_done
  StrCmp $PassiveMode 1 endurance_done
  StrCmp $UpdateMode 1 endurance_done
  IfFileExists "$SYSDIR\Npcap\wpcap.dll" endurance_done
  IfFileExists "$WINDIR\Sysnative\Npcap\wpcap.dll" endurance_done

  ; A registry key need not have a default value. Probe both registry views
  ; without changing the view Tauri uses for its own keys.
  Push $0
  Push $1
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000002, w "SOFTWARE\Npcap", i 0, i 0x20119, *p .r1) i.r0'
  StrCmp $0 0 endurance_key_found
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000002, w "SOFTWARE\Npcap", i 0, i 0x20219, *p .r1) i.r0'
  StrCmp $0 0 endurance_key_found
  Pop $1
  Pop $0
  StrCmp $LANGUAGE ${LANG_ENGLISH} endurance_en
  MessageBox MB_YESNO|MB_ICONINFORMATION|MB_DEFBUTTON2 "La captura de combate y botín en vivo requiere Npcap. ¿Abrir su página de descarga?" /SD IDNO IDYES endurance_download
  Goto endurance_done
  endurance_en:
    MessageBox MB_YESNO|MB_ICONINFORMATION|MB_DEFBUTTON2 "Live combat and loot capture requires Npcap. Open its download page?" /SD IDNO IDYES endurance_download
    Goto endurance_done
  endurance_key_found:
    System::Call 'advapi32::RegCloseKey(p r1)'
    Pop $1
    Pop $0
    Goto endurance_done
  endurance_download:
    ExecShell "open" "https://npcap.com/#download"
  endurance_done:
!macroend
