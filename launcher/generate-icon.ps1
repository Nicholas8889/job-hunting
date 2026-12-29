param(
    [string]$OutputPath = (Join-Path $PSScriptRoot "job-hunting.ico")
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

function New-IconPngBytes {
    param([int]$Size)

    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear([System.Drawing.Color]::Transparent)

    $inkColor = [System.Drawing.Color]::FromArgb(255, 17, 17, 17)       # #111111
    $yellowColor = [System.Drawing.Color]::FromArgb(255, 250, 204, 21)  # #FACC15
    $whiteColor = [System.Drawing.Color]::FromArgb(255, 255, 255, 255)  # #FFFFFF

    $pad = [Math]::Max(1, [int][Math]::Round($Size * 0.06))
    $shadow = [Math]::Max(1, [int][Math]::Round($Size * 0.08))
    $boxSize = $Size - ($pad * 2) - $shadow
    $border = [Math]::Max(1, [int][Math]::Round($Size * 0.065))

    # Neo-brutalist hard drop shadow
    $shadowBrush = New-Object System.Drawing.SolidBrush($inkColor)
    $g.FillRectangle($shadowBrush, $pad + $shadow, $pad + $shadow, $boxSize, $boxSize)

    # Outer white backing + primary yellow square
    $whiteBrush = New-Object System.Drawing.SolidBrush($whiteColor)
    $yellowBrush = New-Object System.Drawing.SolidBrush($yellowColor)
    $g.FillRectangle($whiteBrush, $pad, $pad, $boxSize, $boxSize)

    $innerPad = [Math]::Max(0, [int][Math]::Round($border * 0.45))
    $g.FillRectangle(
        $yellowBrush,
        $pad + $innerPad,
        $pad + $innerPad,
        $boxSize - ($innerPad * 2),
        $boxSize - ($innerPad * 2)
    )

    # Crisp dark border
    $pen = New-Object System.Drawing.Pen($inkColor, $border)
    $pen.Alignment = [System.Drawing.Drawing2D.PenAlignment]::Inset
    $g.DrawRectangle($pen, $pad, $pad, $boxSize, $boxSize)

    # Bold monogram "JH" for >= 24px, crisp geometric bar accent for tiny 16px icon
    if ($Size -ge 24) {
        $fontSize = [float]($boxSize * 0.44)
        $font = New-Object System.Drawing.Font("Georgia", $fontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
        $sf = New-Object System.Drawing.StringFormat
        $sf.Alignment = [System.Drawing.StringAlignment]::Center
        $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
        $rectY = [float]($pad + ($Size * 0.02))
        $rect = New-Object System.Drawing.RectangleF([float]$pad, $rectY, [float]$boxSize, [float]$boxSize)
        $g.DrawString("JH", $font, $shadowBrush, $rect, $sf)
        $sf.Dispose()
        $font.Dispose()
    } else {
        $sq = [Math]::Max(2, [int][Math]::Round($boxSize * 0.42))
        $cx = $pad + [int](($boxSize - $sq) / 2)
        $cy = $pad + [int](($boxSize - $sq) / 2)
        $g.FillRectangle($shadowBrush, $cx, $cy, $sq, $sq)
    }

    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bytes = $ms.ToArray()

    $ms.Dispose()
    $pen.Dispose()
    $yellowBrush.Dispose()
    $whiteBrush.Dispose()
    $shadowBrush.Dispose()
    $g.Dispose()
    $bmp.Dispose()

    return $bytes
}

$sizes = @(16, 32, 48, 64, 256)
$images = @()
foreach ($s in $sizes) {
    $images += ,@($s, (New-IconPngBytes -Size $s))
}

$outDir = Split-Path -Parent $OutputPath
if ($outDir -and -not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

$fs = [System.IO.File]::Open($OutputPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write)
$bw = New-Object System.IO.BinaryWriter($fs)

# ICONDIR header
$bw.Write([UInt16]0)              # Reserved
$bw.Write([UInt16]1)              # Type = 1 (Icon)
$bw.Write([UInt16]$images.Count)  # Image count

$offset = 6 + (16 * $images.Count)
foreach ($item in $images) {
    $sz = [int]$item[0]
    $png = [byte[]]$item[1]
    $dim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }

    $bw.Write($dim)               # Width
    $bw.Write($dim)               # Height
    $bw.Write([byte]0)            # Color count
    $bw.Write([byte]0)            # Reserved
    $bw.Write([UInt16]1)          # Color planes
    $bw.Write([UInt16]32)         # Bits per pixel
    $bw.Write([UInt32]$png.Length)
    $bw.Write([UInt32]$offset)
    $offset += $png.Length
}

foreach ($item in $images) {
    $bw.Write([byte[]]$item[1])
}

$bw.Flush()
$bw.Close()
$fs.Close()

Write-Output "Generated icon: $OutputPath ($((Get-Item $OutputPath).Length) bytes)"
