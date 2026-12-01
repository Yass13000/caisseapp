; Avant d'installer ou de désinstaller : ferme l'application, y compris ses fenêtres cachées
; (impression en cours, etc.). Sans ça, l'installateur restait bloqué sur « application ouverte ».
!macro customCheckAppRunning
  nsExec::Exec `taskkill /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  Sleep 1500
!macroend

; Ancienne caisse installée « pour tous les utilisateurs » (avant la mise à jour automatique) :
; on la désinstalle une fois pour qu'il ne reste qu'une caisse et un seul raccourci.
; Windows demande « Oui » une fois. Jamais pendant une mise à jour silencieuse (personne pour répondre).
!macro customInit
  ${IfNot} ${Silent}
    ReadRegStr $R8 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $R8 != ""
      ${If} ${FileExists} "$R8\Uninstall ${PRODUCT_FILENAME}.exe"
        ExecShellWait "runas" "$R8\Uninstall ${PRODUCT_FILENAME}.exe" "/allusers /S _?=$R8"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
