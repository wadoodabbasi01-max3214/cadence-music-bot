' Starts Sada-e-Dil (music engine + Discord bot) hidden and restarts the supervisor if it ever exits.
Dim sh, root, nodeCmd
Set sh = CreateObject("WScript.Shell")
root = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
root = sh.ExpandEnvironmentStrings(CreateObject("Scripting.FileSystemObject").GetParentFolderName(root))
sh.CurrentDirectory = root
Do
  sh.Run "node.exe """ & root & "\scripts\host-local.mjs""", 0, True
  WScript.Sleep 5000
Loop
