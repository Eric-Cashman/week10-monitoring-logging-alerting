param([int]$Seconds = 120, [string]$BaseUrl = "http://127.0.0.1:3000")
$end = (Get-Date).AddSeconds($Seconds)
while ((Get-Date) -lt $end) {
  1..5 | ForEach-Object { Start-Job { curl.exe -s -o NUL "$using:BaseUrl/api/slow" } | Out-Null }
  Start-Sleep -Milliseconds 800
}
Get-Job | Remove-Job -Force