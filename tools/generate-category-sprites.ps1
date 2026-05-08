Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$AssetsDir = Join-Path $ProjectRoot "public\assets"

$FrameWidth = 96
$FrameHeight = 120
$FrameCount = 8
$SheetWidth = $FrameWidth * $FrameCount

function New-Color($hex) {
    $hex = $hex.TrimStart("#")
    return [System.Drawing.Color]::FromArgb(
        [Convert]::ToInt32($hex.Substring(0, 2), 16),
        [Convert]::ToInt32($hex.Substring(2, 2), 16),
        [Convert]::ToInt32($hex.Substring(4, 2), 16)
    )
}

function New-Brush($hex) {
    return [System.Drawing.SolidBrush]::new((New-Color $hex))
}

function New-Pen($hex, $width = 1) {
    return [System.Drawing.Pen]::new((New-Color $hex), $width)
}

function Fill-Polygon($g, $hex, [int[][]]$points) {
    $brush = New-Brush $hex
    $poly = $points | ForEach-Object { [System.Drawing.Point]::new($_[0], $_[1]) }
    $g.FillPolygon($brush, [System.Drawing.Point[]]$poly)
    $brush.Dispose()
}

function Stroke-Polygon($g, $hex, [int[][]]$points) {
    $pen = New-Pen $hex
    $poly = $points | ForEach-Object { [System.Drawing.Point]::new($_[0], $_[1]) }
    $g.DrawPolygon($pen, [System.Drawing.Point[]]$poly)
    $pen.Dispose()
}

function Fill-Rect($g, $hex, $x, $y, $w, $h) {
    $brush = New-Brush $hex
    $g.FillRectangle($brush, $x, $y, $w, $h)
    $brush.Dispose()
}

function Stroke-Rect($g, $hex, $x, $y, $w, $h) {
    $pen = New-Pen $hex
    $g.DrawRectangle($pen, $x, $y, $w, $h)
    $pen.Dispose()
}

function Fill-Ellipse($g, $hex, $x, $y, $w, $h) {
    $brush = New-Brush $hex
    $g.FillEllipse($brush, $x, $y, $w, $h)
    $brush.Dispose()
}

function Draw-Line($g, $hex, $x1, $y1, $x2, $y2, $width = 1) {
    $pen = New-Pen $hex $width
    $g.DrawLine($pen, $x1, $y1, $x2, $y2)
    $pen.Dispose()
}

function Draw-Isometric-Ground($g) {
    Fill-Polygon $g "#d6d1c3" @(@(8,104), @(45,86), @(82,104), @(45,119))
    Fill-Polygon $g "#a8a296" @(@(8,104), @(45,119), @(45,116), @(16,103))
    Fill-Polygon $g "#7d796f" @(@(82,104), @(45,119), @(45,116), @(74,103))
}

function Draw-WindowGrid($g, $x, $y, $cols, $rows, $onMask, $onColor, $offColor) {
    for ($row = 0; $row -lt $rows; $row++) {
        for ($col = 0; $col -lt $cols; $col++) {
            $bit = ($row * $cols) + $col
            $isOn = (($onMask -band (1 -shl ($bit % 30))) -ne 0)
            $color = if ($isOn) { $onColor } else { $offColor }
            Fill-Rect $g $color ($x + ($col * 9)) ($y + ($row * 10)) 5 6
            Fill-Rect $g "#18313b" ($x + ($col * 9) + 5) ($y + ($row * 10)) 1 6
        }
    }
}

function Draw-Cinema($g, $frame) {
    Draw-Isometric-Ground $g
    $lights = @(0, 1, 3, 7, 15, 31, 63, 127)[$frame]
    Fill-Polygon $g "#2b2f3f" @(@(17,48), @(49,31), @(78,48), @(47,64))
    Fill-Polygon $g "#171d2a" @(@(17,48), @(47,64), @(47,107), @(17,91))
    Fill-Polygon $g "#242a38" @(@(78,48), @(47,64), @(47,107), @(78,91))
    Stroke-Polygon $g "#10151f" @(@(17,48), @(49,31), @(78,48), @(47,64))
    Fill-Rect $g "#f1d76a" 18 56 58 15
    Fill-Rect $g "#c74e3e" 20 59 54 9
    Fill-Rect $g "#f7e9a8" 23 61 48 2
    Fill-Rect $g "#111722" 31 78 22 29
    Fill-Rect $g "#0c1119" 37 82 10 25
    Draw-WindowGrid $g 21 75 2 3 $lights "#f2c65b" "#1d6f86"
    Draw-WindowGrid $g 56 75 2 3 ($lights -bxor 85) "#f2c65b" "#1d6f86"
    Fill-Rect $g "#e7e1d1" 24 47 6 6
    Fill-Rect $g "#e7e1d1" 65 47 6 6
}

function Draw-Supermarket($g, $frame) {
    Draw-Isometric-Ground $g
    $lights = @(3, 7, 15, 31, 63, 127, 255, 511)[$frame]
    Fill-Polygon $g "#3f8f84" @(@(17,48), @(48,30), @(78,48), @(48,64))
    Fill-Polygon $g "#1f716b" @(@(17,48), @(48,64), @(48,108), @(17,91))
    Fill-Polygon $g "#2a8d80" @(@(78,48), @(48,64), @(48,108), @(78,91))
    Stroke-Polygon $g "#154944" @(@(17,48), @(48,30), @(78,48), @(48,64))
    Fill-Rect $g "#f3f0dc" 19 55 57 12
    Fill-Rect $g "#d84f42" 19 55 57 4
    Fill-Rect $g "#f1c75a" 19 63 57 4
    Fill-Rect $g "#f4f0df" 31 76 21 31
    Fill-Rect $g "#164d55" 36 80 10 27
    Draw-WindowGrid $g 21 73 2 3 $lights "#f5d05e" "#1d6f86"
    Draw-WindowGrid $g 56 73 2 3 ($lights -bxor 170) "#f5d05e" "#1d6f86"
    Fill-Rect $g "#e7e1d1" 58 90 10 7
    Fill-Rect $g "#4c5350" 59 97 4 2
    Fill-Rect $g "#4c5350" 66 97 4 2
}

function Draw-Garage($g, $frame) {
    Draw-Isometric-Ground $g
    $lights = @(0, 0, 1, 3, 7, 15, 31, 63)[$frame]
    Fill-Polygon $g "#48515c" @(@(17,50), @(48,33), @(78,50), @(48,67))
    Fill-Polygon $g "#2c3741" @(@(17,50), @(48,67), @(48,108), @(17,92))
    Fill-Polygon $g "#384653" @(@(78,50), @(48,67), @(48,108), @(78,92))
    Fill-Polygon $g "#c84b3d" @(@(20,47), @(48,32), @(75,47), @(48,62))
    Stroke-Polygon $g "#17202a" @(@(20,47), @(48,32), @(75,47), @(48,62))
    Fill-Rect $g "#83909a" 25 73 34 33
    for ($i = 0; $i -lt 4; $i++) { Fill-Rect $g "#4b5963" 27 (77 + ($i * 7)) 30 2 }
    Fill-Rect $g "#202a33" 62 78 10 28
    Draw-WindowGrid $g 21 61 2 1 $lights "#ffd069" "#1f7a91"
    Draw-WindowGrid $g 61 61 1 2 ($lights -bxor 3) "#ffd069" "#1f7a91"
    Fill-Rect $g "#e9d05f" 24 94 30 5
    Fill-Rect $g "#1b2228" 28 99 6 4
    Fill-Rect $g "#1b2228" 46 99 6 4
}

function Draw-House($g, $frame) {
    Draw-Isometric-Ground $g
    $lights = @(0, 1, 3, 2, 6, 14, 15, 7)[$frame]
    Fill-Polygon $g "#a9423a" @(@(15,56), @(47,30), @(80,56), @(48,72))
    Fill-Polygon $g "#72312e" @(@(15,56), @(48,72), @(48,109), @(18,93))
    Fill-Polygon $g "#8d3b35" @(@(80,56), @(48,72), @(48,109), @(77,93))
    Fill-Polygon $g "#ead7b7" @(@(20,62), @(48,76), @(48,109), @(20,94))
    Fill-Polygon $g "#d9bc92" @(@(76,62), @(48,76), @(48,109), @(76,94))
    Stroke-Polygon $g "#5b2424" @(@(15,56), @(47,30), @(80,56), @(48,72))
    Fill-Rect $g "#68372d" 37 86 13 23
    Fill-Rect $g "#f3c65f" 46 96 2 2
    Draw-WindowGrid $g 25 74 1 2 $lights "#f4cf67" "#317f95"
    Draw-WindowGrid $g 58 75 1 2 ($lights -shr 1) "#f4cf67" "#317f95"
    Fill-Rect $g "#546a72" 61 37 7 13
    Fill-Rect $g "#2d3b42" 59 34 10 4
}

function Draw-Hospital($g, $frame) {
    Draw-Isometric-Ground $g
    $lights = @(1, 3, 7, 15, 31, 63, 127, 255)[$frame]
    Fill-Polygon $g "#d7e6e7" @(@(18,45), @(48,28), @(77,45), @(48,62))
    Fill-Polygon $g "#a9c7ca" @(@(18,45), @(48,62), @(48,109), @(18,92))
    Fill-Polygon $g "#c1dadd" @(@(77,45), @(48,62), @(48,109), @(77,92))
    Stroke-Polygon $g "#6a858a" @(@(18,45), @(48,28), @(77,45), @(48,62))
    Fill-Rect $g "#e95a4d" 42 36 12 4
    Fill-Rect $g "#e95a4d" 46 32 4 12
    Fill-Rect $g "#59676d" 36 81 24 28
    Fill-Rect $g "#f3f4e8" 38 84 20 25
    Fill-Rect $g "#2b434d" 46 87 4 22
    Draw-WindowGrid $g 23 64 2 3 $lights "#f4d46a" "#2d8ca2"
    Draw-WindowGrid $g 57 64 2 3 ($lights -bxor 90) "#f4d46a" "#2d8ca2"
    Fill-Rect $g "#e95a4d" 64 50 8 3
    Fill-Rect $g "#e95a4d" 66 47 3 8
}

function Draw-Government($g, $frame) {
    Draw-Isometric-Ground $g
    $lights = @(1, 3, 7, 15, 31, 63, 127, 255)[$frame]
    Fill-Polygon $g "#cfd8dc" @(@(17,48), @(48,29), @(79,48), @(48,66))
    Fill-Polygon $g "#8fa3ad" @(@(17,48), @(48,66), @(48,109), @(17,92))
    Fill-Polygon $g "#aebfc6" @(@(79,48), @(48,66), @(48,109), @(79,92))
    Stroke-Polygon $g "#536a75" @(@(17,48), @(48,29), @(79,48), @(48,66))
    Fill-Polygon $g "#e6d8a8" @(@(27,50), @(48,38), @(69,50), @(48,62))
    Fill-Rect $g "#5d7280" 24 61 49 5
    foreach ($x in @(27, 38, 49, 60)) {
        Fill-Rect $g "#f1ead3" $x 68 6 31
        Fill-Rect $g "#5d7280" ($x - 1) 99 8 4
    }
    Fill-Rect $g "#30444f" 40 84 16 25
    Fill-Rect $g "#f2cd62" 47 94 2 2
    Draw-WindowGrid $g 22 72 1 2 $lights "#f4d068" "#2a8398"
    Draw-WindowGrid $g 67 72 1 2 ($lights -bxor 3) "#f4d068" "#2a8398"
    Fill-Rect $g "#d34b41" 46 39 4 10
    Fill-Rect $g "#f4d068" 44 36 8 4
}

function Draw-WaterPump($g, $frame) {
    Draw-Isometric-Ground $g
    $pulse = @(0, 1, 2, 3, 2, 1, 0, 1)[$frame]
    Fill-Polygon $g "#386a7a" @(@(21,51), @(49,34), @(76,51), @(48,68))
    Fill-Polygon $g "#244a59" @(@(21,51), @(48,68), @(48,107), @(21,91))
    Fill-Polygon $g "#2f6070" @(@(76,51), @(48,68), @(48,107), @(76,91))
    Stroke-Polygon $g "#173342" @(@(21,51), @(49,34), @(76,51), @(48,68))
    Fill-Rect $g "#c7d9dd" 29 75 14 32
    Fill-Rect $g "#e4eef0" 33 68 22 9
    Fill-Rect $g "#93aeb6" 49 77 7 30
    Fill-Rect $g "#8fd3e8" 59 80 11 6
    Fill-Rect $g "#2d3f47" 68 82 5 20
    Fill-Rect $g "#d4b55f" 24 91 10 15
    Fill-Rect $g "#7ed6ef" 27 (82 + $pulse) 4 5
    Fill-Rect $g "#7ed6ef" 56 (88 + $pulse) 5 5
    Fill-Ellipse $g "#74cce8" 62 (94 + $pulse) 8 5
    Fill-Ellipse $g "#b7edf7" 64 (95 + $pulse) 3 2
}

function Draw-Satellite($g, $frame) {
    Draw-Isometric-Ground $g
    $signal = @(0, 1, 2, 3, 2, 1, 0, 1)[$frame]
    Fill-Rect $g "#536875" 43 68 7 40
    Fill-Rect $g "#2f3f49" 36 104 22 5
    Draw-Line $g "#2f3f49" 46 70 27 48 2
    Fill-Polygon $g "#b9cbd2" @(@(18,41), @(48,52), @(39,77), @(15,61))
    Fill-Polygon $g "#78909b" @(@(18,41), @(48,52), @(39,77), @(25,61))
    Stroke-Polygon $g "#344b55" @(@(18,41), @(48,52), @(39,77), @(15,61))
    Fill-Ellipse $g "#e8f1f3" 32 54 8 8
    Fill-Rect $g "#e5c75e" 54 42 15 10
    Fill-Rect $g "#6f8793" 58 52 7 31
    Fill-Rect $g "#2f3f49" 53 82 17 6
    if ($signal -ge 1) {
        Draw-Line $g "#f3cc61" 53 44 65 33 2
        Draw-Line $g "#f3cc61" 55 48 72 42 2
    }
    if ($signal -ge 2) {
        Draw-Line $g "#8fd3e8" 56 39 73 24 2
        Draw-Line $g "#8fd3e8" 60 50 82 49 2
    }
    if ($signal -ge 3) {
        Draw-Line $g "#ffffff" 63 36 82 20 2
        Draw-Line $g "#ffffff" 64 53 86 58 2
    }
}

$sprites = @(
    @{ Name = "entertainment"; Draw = ${function:Draw-Cinema} },
    @{ Name = "groceries"; Draw = ${function:Draw-Supermarket} },
    @{ Name = "transport"; Draw = ${function:Draw-Garage} },
    @{ Name = "housing"; Draw = ${function:Draw-House} },
    @{ Name = "health"; Draw = ${function:Draw-Hospital} },
    @{ Name = "local-tax"; Draw = ${function:Draw-Government} },
    @{ Name = "utilities"; Draw = ${function:Draw-WaterPump} },
    @{ Name = "communications"; Draw = ${function:Draw-Satellite} }
)

foreach ($sprite in $sprites) {
    $sheet = [System.Drawing.Bitmap]::new($SheetWidth, $FrameHeight, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($sheet)
    $graphics.Clear([System.Drawing.Color]::Transparent)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::None
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half

    for ($frame = 0; $frame -lt $FrameCount; $frame++) {
        $state = $graphics.Save()
        $graphics.TranslateTransform($frame * $FrameWidth, 0)
        $graphics.TranslateTransform(0, 118)
        $graphics.ScaleTransform(1, 1.2)
        $graphics.TranslateTransform(0, -118)
        & $sprite.Draw $graphics $frame
        $graphics.Restore($state)
    }

    $outPath = Join-Path $AssetsDir "$($sprite.Name)-sprite.png"
    $sheet.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $sheet.Dispose()
    Write-Host "Wrote $outPath"
}
