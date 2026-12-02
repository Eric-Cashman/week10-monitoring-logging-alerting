param([int]$Seconds = 120, [string]$BaseUrl = "http://127.0.0.1:3000")
$end = (Get-Date).AddSeconds($Seconds)
while ((Get-Date) -lt $end) {
  curl.exe -s -o NUL "$BaseUrl/api/error"
  Start-Sleep -Milliseconds 100
}