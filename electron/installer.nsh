!macro customInstall
  WriteRegStr HKCU "Software\Classes\mashforge" "" "URL:MashForge Protocol"
  WriteRegStr HKCU "Software\Classes\mashforge" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\mashforge\shell\open\command" "" '"$INSTDIR\MashForge.exe" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\mashforge"
!macroend
