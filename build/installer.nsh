; Avant d'installer ou de désinstaller : ferme l'application, y compris ses fenêtres cachées
; (impression en cours, etc.). Sans ça, l'installateur restait bloqué sur « application ouverte ».
!macro customCheckAppRunning
  ; Mise à jour automatique : c'est la caisse qui a lancé cet installateur, puis elle se ferme.
  ; On lui laisse 15 s pour le faire : la forcer trop tôt (/T) arrêterait aussi l'installateur.
  ${If} ${isUpdated}
    StrCpy $R7 0
    ${Do}
      nsExec::Exec `cmd /c tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /NH | find /I "${APP_EXECUTABLE_FILENAME}"`
      Pop $0
      ${If} $0 != 0
        ${Break}
      ${EndIf}
      Sleep 1000
      IntOp $R7 $R7 + 1
    ${LoopUntil} $R7 >= 15
    nsExec::Exec `taskkill /F /IM "${APP_EXECUTABLE_FILENAME}"`
    Pop $0
  ${EndIf}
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
