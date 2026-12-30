# Prints "title|status" of Llamp's Windows media session; "next" or "pause" presses that media key.
param([string]$Action = "")
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object { $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
  Select-Object -First 1
function Await($Operation, [Type]$Result) {
  $task = $asTask.MakeGenericMethod($Result).Invoke($null, @($Operation))
  if (-not $task.Wait(10000)) { throw "timed out" }
  $task.Result
}
$manager = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$props = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$sessions = (Await ($manager::RequestAsync()) $manager).GetSessions()
foreach ($s in $sessions) {
  if ($Action -eq "next") { [void](Await ($s.TrySkipNextAsync()) ([bool])) }
  if ($Action -eq "pause") { [void](Await ($s.TryPauseAsync()) ([bool])) }
  "$((Await ($s.TryGetMediaPropertiesAsync()) $props).Title)|$($s.GetPlaybackInfo().PlaybackStatus)"
}
