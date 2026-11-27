# Escalas no RH Controle

A tela **Escalas** lê a última cópia salva de cada competência no banco do RH. **Atualizar** consulta as escalas oficiais em Supervisores para todas as cidades e frentes daquele mês. Se o conteúdo mudou, o RH grava uma nova versão da cópia do mês. Se estiver igual ou se o mês estiver sem escala na origem, a versão e a data da última gravação são preservadas.

O Excel inclui os colaboradores dos filtros de nome, cidade e frente. A escolha da data na tela serve para consultar os turnos de um dia. O relatório cobre o mês inteiro, com resumo por colaborador e detalhamento diário.

No resumo, **Escala fixa** mostra a folga declarada em Supervisores e, quando constar nos títulos de todas as abas oficiais da frente, o regime da escala. As cópias anteriores já mostram a folga salva. Depois de publicar as funções atualizadas, use **Atualizar** para consultar o regime na origem.

## Instalar a tabela no Supabase RH

Execute no PowerShell com a conta do Supabase RH (`kdbnheeosaptxpwkmjbz`). A migração é aplicada uma vez. Se a versão `20261127112537` já constar como aplicada, siga para **Conectar os dois projetos**.

```powershell
Set-Location -LiteralPath 'D:\sistemas\sistemaadm'
npx --yes supabase@2.121.0 login
```

```powershell
& {
    $rhScheduleProject = 'kdbnheeosaptxpwkmjbz'
    npx --yes supabase@2.121.0 link --project-ref $rhScheduleProject
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao vincular o Supabase RH.' }

    npx --yes supabase@2.121.0 db query --linked --project-ref $rhScheduleProject --file 'supabase/migrations/20261127112537_rh_schedule_snapshots.sql'
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao instalar a tabela de escalas no RH.' }

    npx --yes supabase@2.121.0 migration repair 20261127112537 --status applied --linked
    if ($LASTEXITCODE -ne 0) { throw 'A tabela foi instalada. Confira o registro da migração no RH.' }
}
```

## Conectar os dois projetos

`read-rh-schedules` é instalada em Supervisores (`rwstmomeldwrjmczrmnp`) a partir da pasta de integração deste repositório. Ela autentica a conexão entre as duas funções com `RH_SCHEDULES_TOKEN` e consulta a tabela oficial `schedule_uploads`. `sync-rh-schedules` é instalada no RH e exige uma sessão de RH ou administrador ativo.

Cole o bloco inteiro no PowerShell. O comando confere o projeto visível no login atual e, se precisar trocar de conta, mostra o link de autenticação. Abra esse link no perfil do Chrome que tem acesso ao projeto indicado e digite o código de verificação no próprio terminal. A conta precisa ter acesso para publicar funções e configurar segredos no projeto correspondente.

```powershell
& {
    Set-Location -LiteralPath 'D:\sistemas\sistemaadm'

    function Test-ScheduleProjectAccess([string]$ProjectRef) {
        $scheduleProjectList = npx --yes supabase@2.121.0 projects list --output-format json
        if ($LASTEXITCODE -ne 0) { return $false }
        return ($scheduleProjectList -join [Environment]::NewLine).Contains($ProjectRef)
    }

    function Enter-ScheduleProject([string]$ProjectRef, [string]$ProjectLabel) {
        if (Test-ScheduleProjectAccess $ProjectRef) { return }
        Write-Host "Abra o link que aparecer no perfil do Chrome com acesso a $ProjectLabel."
        npx --yes supabase@2.121.0 login --no-browser
        if ($LASTEXITCODE -ne 0) { throw "Falha no login de $ProjectLabel." }
        if (-not (Test-ScheduleProjectAccess $ProjectRef)) {
            throw "A conta conectada não tem acesso ao projeto $ProjectLabel ($ProjectRef)."
        }
    }

    $rhScheduleProject = 'kdbnheeosaptxpwkmjbz'
    $scheduleSourceProject = 'rwstmomeldwrjmczrmnp'
    $scheduleSourceWorkdir = (Resolve-Path -LiteralPath 'integrations/supervisores').Path
    $scheduleSourceUrl = "https://$scheduleSourceProject.supabase.co/functions/v1/read-rh-schedules"

    Enter-ScheduleProject $scheduleSourceProject 'Supervisores'
    $scheduleSecretFile = New-TemporaryFile
    try {
        $scheduleKeyBytes = New-Object byte[] 32
        $scheduleRng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try { $scheduleRng.GetBytes($scheduleKeyBytes) } finally { $scheduleRng.Dispose() }
        $scheduleKey = [BitConverter]::ToString($scheduleKeyBytes).Replace('-', '').ToLowerInvariant()

        Set-Content -LiteralPath $scheduleSecretFile.FullName -Encoding ascii -Value "RH_SCHEDULES_TOKEN=$scheduleKey"
        npx --yes supabase@2.121.0 secrets set --project-ref $scheduleSourceProject --env-file $scheduleSecretFile.FullName
        if ($LASTEXITCODE -ne 0) { throw 'Falha ao configurar a integração em Supervisores.' }

        npx --yes supabase@2.121.0 functions deploy read-rh-schedules --workdir $scheduleSourceWorkdir --project-ref $scheduleSourceProject --no-verify-jwt --use-api
        if ($LASTEXITCODE -ne 0) { throw 'Falha ao publicar a leitura oficial em Supervisores.' }

        Enter-ScheduleProject $rhScheduleProject 'RH'
        Add-Content -LiteralPath $scheduleSecretFile.FullName -Encoding ascii -Value "SUPERVISORES_SCHEDULES_URL=$scheduleSourceUrl"
        npx --yes supabase@2.121.0 secrets set --project-ref $rhScheduleProject --env-file $scheduleSecretFile.FullName
        if ($LASTEXITCODE -ne 0) { throw 'Falha ao configurar a integração no RH.' }

        npx --yes supabase@2.121.0 functions deploy sync-rh-schedules --project-ref $rhScheduleProject --use-api
        if ($LASTEXITCODE -ne 0) { throw 'Falha ao publicar a atualização de escalas no RH.' }
    } finally {
        Remove-Item -LiteralPath $scheduleSecretFile.FullName -ErrorAction SilentlyContinue
    }
}
```

Publique o frontend do RH pelo fluxo de publicação do repositório. Na primeira validação, selecione **12/2026** e clique em **Atualizar**. Use o filtro de cidade **Fortaleza** e de frente **Desconexão** para gerar o Excel daquele grupo. Um segundo clique com o mesmo conteúdo deve retornar **A cópia do RH já está atualizada**.

## Publicar com dois PowerShells abertos

Use esta opção quando Supervisores e RH estiverem em janelas separadas na mesma conta do Windows. A migração no Supabase RH deve estar aplicada. Execute os blocos em ordem. Eles compartilham a chave de integração por um arquivo temporário que é removido depois da publicação no RH.

### 1. Na janela de Supervisores

Use o PowerShell que aponta para `D:\sistemas\supervisores`. A função é carregada da pasta de integração do RH e publicada no projeto `supervisortechnet` (`rwstmomeldwrjmczrmnp`).

```powershell
& {
    $scheduleSourceWorkdir = (Resolve-Path -LiteralPath 'D:\sistemas\sistemaadm\integrations\supervisores' -ErrorAction Stop).Path
    $scheduleBridgeFile = Join-Path $env:TEMP 'rh-escalas-integracao.env'

    if (-not (Test-Path -LiteralPath $scheduleBridgeFile)) {
        $scheduleKeyBytes = New-Object byte[] 32
        $scheduleRng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try { $scheduleRng.GetBytes($scheduleKeyBytes) } finally { $scheduleRng.Dispose() }
        $scheduleKey = [BitConverter]::ToString($scheduleKeyBytes).Replace('-', '').ToLowerInvariant()
        Set-Content -LiteralPath $scheduleBridgeFile -Encoding ascii -Value "RH_SCHEDULES_TOKEN=$scheduleKey" -ErrorAction Stop
    }
    if ((Get-Content -LiteralPath $scheduleBridgeFile -Raw -ErrorAction Stop).Trim() -cnotmatch '^RH_SCHEDULES_TOKEN=[a-f0-9]{64}$') {
        throw 'O arquivo temporário de integração tem formato inválido.'
    }

    npx --yes supabase@3.3.0 secrets set --remote=rwstmomeldwrjmczrmnp --workdir $scheduleSourceWorkdir --env-file $scheduleBridgeFile --yes
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao configurar o segredo em Supervisores. Confira o login desta janela.' }

    npx --yes supabase@3.3.0 functions deploy read-rh-schedules --remote=rwstmomeldwrjmczrmnp --workdir $scheduleSourceWorkdir --no-verify-jwt --use-api --yes
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao publicar read-rh-schedules em Supervisores.' }
}
```

### 2. Na janela do RH

Quando `read-rh-schedules` aparecer como publicada, execute este bloco no PowerShell que aponta para `D:\sistemas\sistemaadm`. Ele publica a função de atualização no projeto do RH (`kdbnheeosaptxpwkmjbz`).

```powershell
& {
    Set-Location -LiteralPath 'D:\sistemas\sistemaadm' -ErrorAction Stop
    $scheduleBridgeFile = Join-Path $env:TEMP 'rh-escalas-integracao.env'
    $scheduleTokenLine = (Get-Content -LiteralPath $scheduleBridgeFile -Raw -ErrorAction Stop).Trim()
    if ($scheduleTokenLine -cnotmatch '^RH_SCHEDULES_TOKEN=[a-f0-9]{64}$') {
        throw 'A chave temporária é inválida. Confira o bloco executado em Supervisores.'
    }

    $scheduleRhEnv = New-TemporaryFile
    try {
        Set-Content -LiteralPath $scheduleRhEnv.FullName -Encoding ascii -Value @(
            $scheduleTokenLine
            'SUPERVISORES_SCHEDULES_URL=https://rwstmomeldwrjmczrmnp.supabase.co/functions/v1/read-rh-schedules'
        ) -ErrorAction Stop
        npx --yes supabase@2.121.0 secrets set --project-ref kdbnheeosaptxpwkmjbz --env-file $scheduleRhEnv.FullName
        if ($LASTEXITCODE -ne 0) { throw 'Falha ao configurar os segredos no RH. Confira o login desta janela.' }

        npx --yes supabase@2.121.0 functions deploy sync-rh-schedules --project-ref kdbnheeosaptxpwkmjbz --use-api
        if ($LASTEXITCODE -ne 0) { throw 'Falha ao publicar sync-rh-schedules no RH.' }
        Remove-Item -LiteralPath $scheduleBridgeFile -ErrorAction Stop
    } finally {
        Remove-Item -LiteralPath $scheduleRhEnv.FullName -ErrorAction SilentlyContinue
    }
}
```

As janelas podem compartilhar o login salvo pela CLI. Se aparecer erro de permissão em Supervisores, execute `npx --yes supabase@3.3.0 login --no-browser`, abra o link com a conta de Supervisores e repita o primeiro bloco. Se o erro aparecer no RH, use `npx --yes supabase@2.121.0 login --no-browser`, abra com a conta do RH e repita o segundo bloco. Digite o código de verificação no terminal.

## Publicar o regime da escala fixa em uma instalação existente

No PowerShell autenticado em **Supervisores**, publique a função que inclui o título da aba oficial na consulta. Ela reutiliza a conexão já configurada.

```powershell
npx --yes supabase@3.3.0 functions deploy read-rh-schedules --remote=rwstmomeldwrjmczrmnp --workdir 'D:\sistemas\sistemaadm\integrations\supervisores' --no-verify-jwt --use-api --yes
```

No PowerShell de `D:\sistemas\sistemaadm` autenticado no **RH**, publique a função que lê o regime informado pela origem.

```powershell
npx --yes supabase@2.121.0 functions deploy sync-rh-schedules --project-ref kdbnheeosaptxpwkmjbz --use-api
```

Com o frontend atualizado, clique em **Atualizar** na competência desejada e gere um novo Excel.
