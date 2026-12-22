; Take away what the app told the browsers about itself. electron/clipkeep/browser.ts writes these
; again at every start, so an update that uninstalls the old version first loses nothing.
!macro customUnInstall
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.clipkeep.app"
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.clipkeep.app"
  DeleteRegKey HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.clipkeep.app"
!macroend
