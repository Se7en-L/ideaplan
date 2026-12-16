# 用真正的 Excel 后台打开工作台导出的 xlsx：不报修复、10 张表都在、内容对得上。只读打开，不改文件
# 用法（在项目根目录）：powershell -NoProfile -ExecutionPolicy Bypass -File test\excel-open-check.ps1 samples\工作统计示例_月度.xlsx samples\工作统计示例_年度.xlsx
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Files)
$ErrorActionPreference = 'Stop'
$script:failed = 0
function Report($ok, $text) {
    $mark = 'FAIL'
    if ($ok) { $mark = 'ok  ' } else { $script:failed++ }
    Write-Output ('  [' + $mark + '] ' + $text)
}
$xl = $null
try {
    $xl = New-Object -ComObject Excel.Application
    $xl.Visible = $false
    $xl.DisplayAlerts = $false
    foreach ($f in $Files) {
        $full = (Resolve-Path $f).Path
        Write-Output ('文件：' + $f)
        $wb = $xl.Workbooks.Open($full, 0, $true)
        try {
            $names = @()
            foreach ($ws in $wb.Worksheets) { $names += $ws.Name }
            $expect = @('概览', '分方向', '分类别', '分状态', '分角色', '分负责人', '月度趋势', '事项明细', '成果清单', '风险与计划')
            Report (($names -join ',') -eq ($expect -join ',')) ('打开没有报错，工作表：' + ($names -join ','))
            $ov = $wb.Worksheets.Item('概览')
            $b2 = $ov.Range('B2').Value2
            $rows = $ov.UsedRange.Rows.Count
            Report (($ov.Range('A1').Text -eq '指标') -and ($rows -eq 12) -and ($b2 -is [double])) ('概览：A1=' + $ov.Range('A1').Text + '，表头加粗=' + $ov.Range('A1').Font.Bold + '，行数=' + $rows + '，高价值投入占比=' + $b2)
            $dt = $wb.Worksheets.Item('事项明细')
            $okDetail = ($dt.UsedRange.Rows.Count -ge 20) -and ($dt.Range('A1').Text -eq '编号') -and ($dt.Range('M1').Text -eq '下一步')
            Report $okDetail ('事项明细：行数=' + $dt.UsedRange.Rows.Count + '，第一行=' + $dt.Range('A2').Text + ' ' + $dt.Range('B2').Text)
            $tr = $wb.Worksheets.Item('月度趋势')
            Report ($tr.UsedRange.Rows.Count -eq 13) ('月度趋势：行数=' + $tr.UsedRange.Rows.Count + '，末行=' + $tr.Range('A13').Text + ' ' + $tr.Range('B13').Text + '%')
        } finally {
            $wb.Close($false)
        }
    }
} catch {
    $script:failed++
    Write-Output ('  [FAIL] 打开出错：' + $_.Exception.Message)
} finally {
    if ($xl) { $xl.Quit(); [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) }
}
if ($script:failed) { Write-Output ('有 ' + $script:failed + ' 项未通过'); exit 1 } else { Write-Output '真正的 Excel 打开检查全部通过'; exit 0 }
