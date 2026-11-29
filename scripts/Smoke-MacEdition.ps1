# Prueba de humo de la edición Mac en el runner de Windows de GitHub.
#
# Arranca el dock recién compilado, saca capturas de la pantalla en cada
# paso (dock solo, dock con Launchpad/Spotlight en segundo plano, Launchpad,
# Spotlight y la pila de Descargas) y guarda lo que el dock y Ajustes
# escriben en stderr. Todo queda en `out/` para adjuntarlo a la release.
#
# Uso: scripts/Smoke-MacEdition.ps1 -Release target/release -Out out

param(
    [string]$Release = 'target/release',
    [string]$Out = 'out'
)

$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
$dock = (Resolve-Path (Join-Path $Release 'muelle.exe')).Path
$settings = (Resolve-Path (Join-Path $Release 'muelle-settings.exe')).Path

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
function Shot([string]$name) {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $mode = [System.Drawing.CopyPixelOperation]::SourceCopy -bor [System.Drawing.CopyPixelOperation]::CaptureBlt
    $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size, $mode)
    $bitmap.Save((Join-Path $Out "smoke-$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose(); $bitmap.Dispose()
    "captura $name ($($bounds.Width)x$($bounds.Height))"
}

function Processes([string]$name) {
    Get-Process muelle, muelle-settings -ErrorAction SilentlyContinue |
        Select-Object Name, Id, @{ n = 'MB'; e = { [math]::Round($_.WorkingSet64 / 1MB) } }, MainWindowTitle |
        Format-Table -AutoSize | Out-String | Set-Content (Join-Path $Out "smoke-$name-procesos.txt")
}

function Stop-Muelle {
    Start-Process $dock -ArgumentList '--quit' -Wait -ErrorAction SilentlyContinue
    Start-Sleep 2
    Get-Process muelle, muelle-settings -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep 2
}

# Algo de contenido en Descargas para la pila.
$downloads = Join-Path $env:USERPROFILE 'Downloads'
New-Item -ItemType Directory -Force $downloads | Out-Null
foreach ($file in 'Informe final.pdf', 'Foto del viaje.png', 'Notas.txt', 'Proyecto.zip', 'Presupuesto 2027.xlsx') {
    Set-Content (Join-Path $downloads $file) 'muelle' -ErrorAction SilentlyContinue
}
Shot '0-escritorio'

# 1. El dock solo, sin el proceso en segundo plano.
$env:MUELLE_NO_LAUNCHER = '1'
Start-Process $dock -RedirectStandardError (Join-Path $Out 'smoke-1-dock-stderr.txt') -RedirectStandardOutput (Join-Path $Out 'smoke-1-dock-stdout.txt')
Start-Sleep 15
Shot '1-dock-solo'
Processes '1'
Stop-Muelle
Remove-Item Env:MUELLE_NO_LAUNCHER

# 2. El dock como lo instala el usuario: arranca Launchpad/Spotlight a los 3 s.
Start-Process $dock -RedirectStandardError (Join-Path $Out 'smoke-2-dock-stderr.txt') -RedirectStandardOutput (Join-Path $Out 'smoke-2-dock-stdout.txt')
Start-Sleep 20
Shot '2-dock-con-launcher'
Processes '2'

# 3. Launchpad, Spotlight y la pila, pedidos como los pide el dock.
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
Start-Process $settings -ArgumentList '--launcher', '--launchpad' -RedirectStandardError (Join-Path $Out 'smoke-3-settings-stderr.txt')
Start-Sleep 5
Shot '3-launchpad'
Start-Process $settings -ArgumentList '--launcher', '--spotlight'
Start-Sleep 4
Shot '4-spotlight'
Start-Process $settings -ArgumentList '--launcher', '--spotlight'
Start-Sleep 2
$x = [int]($screen.Width * 0.62); $y = $screen.Height - 80
Start-Process $settings -ArgumentList '--launcher', '--stack-bottom', $x, $y
Start-Sleep 4
Shot '5-pila'
Processes '5'

Stop-Muelle
$log = Join-Path $env:LOCALAPPDATA 'Muelle\muelle.log'
if (Test-Path $log) { Copy-Item $log (Join-Path $Out 'smoke-muelle.log') }
Get-ChildItem $Out | Select-Object Name, Length | Format-Table | Out-String | Write-Host
foreach ($text in Get-ChildItem $Out -Filter 'smoke-*.txt') {
    Write-Host "----- $($text.Name)"
    Get-Content $text.FullName -ErrorAction SilentlyContinue | Select-Object -First 80 | Write-Host
}
