# 全部 IO 在 .NET 内完成，参数用字节编码传递
$icoPath = 'd:\Downloads\Gourd.ico'
$outDir  = 'd:\应用开发\浏览器插件\Gourd\assets\icons'

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'

$src = @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Text;

public static class IcoTool {
    public static string Run(string icoPath, string outDir) {
        StringBuilder sb = new StringBuilder();

        byte[] data = File.ReadAllBytes(icoPath);
        int count = BitConverter.ToInt16(data, 4);
        sb.AppendLine("ICO contains " + count + " entries.");

        Directory.CreateDirectory(outDir);

        int sourceW = 0, sourceH = 0;
        Bitmap master = null;

        for (int i = 0; i < count && master == null; i++) {
            int off = 6 + 16 * i;
            int w = data[off];
            int h = data[off + 1];
            if (w == 0) w = 256;
            if (h == 0) h = 256;
            if (w != 256) continue;
            int sz  = BitConverter.ToInt32(data, off + 8);
            int offs  = BitConverter.ToInt32(data, off + 12);
            if (sz <= 0 || offs < 0 || offs + sz > data.Length) continue;
            try {
                byte[] payload = new byte[sz];
                Buffer.BlockCopy(data, offs, payload, 0, sz);
                using (MemoryStream ms = new MemoryStream(payload)) {
                    Image img = Image.FromStream(ms);
                    master = new Bitmap(img);
                    sourceW = master.Width;
                    sourceH = master.Height;
                    img.Dispose();
                }
                sb.AppendLine("Decoded entry #" + i + " (" + w + "x" + w + ") -> actual " + sourceW + "x" + sourceH);
            } catch (Exception ex) {
                sb.AppendLine("Entry #" + i + " failed: " + ex.Message);
            }
        }

        if (master == null) {
            sb.AppendLine("ERROR: Could not decode any entry.");
            return sb.ToString();
        }

        int[] sizes = new int[] { 16, 32, 48, 128 };
        foreach (int sz in sizes) {
            string outPath = Path.Combine(outDir, "icon-" + sz + ".png");
            using (Bitmap bmp = new Bitmap(sz, sz)) {
                using (Graphics g = Graphics.FromImage(bmp)) {
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.Clear(Color.Transparent);
                    g.DrawImage(master, 0, 0, sz, sz);
                }
                bmp.Save(outPath, ImageFormat.Png);
                sb.AppendLine("Saved: " + outPath);
            }
        }

        master.Dispose();
        return sb.ToString();
    }
}
"@

Add-Type -TypeDefinition $src -Language CSharp -ReferencedAssemblies 'System.Drawing'

$result = [IcoTool]::Run($icoPath, $outDir)
Write-Host $result
