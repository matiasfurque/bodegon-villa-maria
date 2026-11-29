#Requires -Version 7.2
param(
    [Parameter(Mandatory)]
    [string] $LinkedRoot
)

$ErrorActionPreference = 'Stop'
$origin = 'https://bodegon-villa-maria-git-feature-o-d2cffd-matiasfurques-projects.vercel.app'
$expectedCommit = git -C $PSScriptRoot rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $expectedCommit -cnotmatch '^[0-9a-f]{40}$') { throw 'No se pudo identificar el commit local.' }
$link = Get-Content -Raw -LiteralPath (Join-Path $LinkedRoot '.vercel/project.json') | ConvertFrom-Json
if ($link.projectId -ne 'prj_eLaA3TUJ1p1A6ljGXFZjB4l31mnA' -or $link.orgId -ne 'team_faIIg7pVDzFTnUWcg5Kh2zOf') {
    throw 'La carpeta enlazada no corresponde al proyecto Vercel de Bodegón Villa María.'
}
$cfg = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'config.example.json') | ConvertFrom-Json
$cfg.allowedTestOrigins = @($origin)
$cfg.maxRuntimeSeconds = 90

# The isolated directory contains only project identifiers and non-secret config.
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('bvm-inspect-' + [guid]::NewGuid().ToString('N'))
$saved = @{}
foreach ($name in @('DATABASE_URL', 'DIRECT_URL', 'AUTH_SECRET', 'VERCEL_OIDC_TOKEN',
    'BVM_SIM_ORIGIN', 'BVM_SIM_VERIFIED_PREVIEW_ORIGIN', 'BVM_SIM_EXPECTED_COMMIT', 'BVM_SIM_STOP_FILE',
    'BVM_SIM_WAITER_USER', 'BVM_SIM_COOK_USER', 'BVM_SIM_WAITER_PASSWORD', 'BVM_SIM_COOK_PASSWORD')) {
    $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
    $linkDir = New-Item -ItemType Directory -Path (Join-Path $sandbox '.vercel')
    $link | Select-Object projectId, orgId, projectName | ConvertTo-Json |
        Set-Content -LiteralPath (Join-Path $linkDir.FullName 'project.json') -Encoding utf8
    $config = Join-Path $sandbox 'config.preview.json'
    $cfg | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $config -Encoding utf8

    Remove-Item Env:DATABASE_URL, Env:DIRECT_URL, Env:AUTH_SECRET, Env:VERCEL_OIDC_TOKEN -ErrorAction SilentlyContinue
    $env:BVM_SIM_ORIGIN = $origin
    $env:BVM_SIM_EXPECTED_COMMIT = $expectedCommit
    $env:BVM_SIM_VERIFIED_PREVIEW_ORIGIN = $origin
    $env:BVM_SIM_STOP_FILE = Join-Path $PSScriptRoot 'STOP'
    $env:BVM_SIM_WAITER_USER = 'empleado'
    $env:BVM_SIM_COOK_USER = 'cocinero'
    if (!$env:BVM_SIM_WAITER_PASSWORD) {
        $env:BVM_SIM_WAITER_PASSWORD = Read-Host 'Contraseña de Empleado de Preview' -MaskInput
    }
    if (!$env:BVM_SIM_COOK_PASSWORD) {
        $env:BVM_SIM_COOK_PASSWORD = Read-Host 'Contraseña de Cocinero de Preview' -MaskInput
    }
    if (!$env:BVM_SIM_WAITER_PASSWORD -or !$env:BVM_SIM_COOK_PASSWORD) {
        throw 'Se requieren las contraseñas de ambas cuentas ficticias.'
    }

    $runner = Join-Path $PSScriptRoot 'run.mts'
    $npx = if ($IsWindows) { 'npx.cmd' } else { 'npx' }
    & $npx --yes vercel --cwd $sandbox env run --environment=preview --git-branch=feature/operation-simulator -- node $runner --inspect --config $config
    if ($LASTEXITCODE -ne 0) { throw "La inspección terminó con código $LASTEXITCODE." }
} finally {
    foreach ($name in $saved.Keys) {
        if ($null -eq $saved[$name]) {
            Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
        } else {
            [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process')
        }
    }
    Remove-Item -LiteralPath (Join-Path $sandbox '.vercel/project.json'), (Join-Path $sandbox 'config.preview.json') -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $sandbox '.vercel'), $sandbox -ErrorAction SilentlyContinue
}
