; Extra NSIS steps for electron-builder.

; On uninstall, remove the "Start with Windows" entry so Windows doesn't try
; to launch a program that is gone. Skipped during an update, where the old
; version is uninstalled first and the setting should survive.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCT_NAME}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${PRODUCT_NAME}"
  ${endIf}
!macroend
