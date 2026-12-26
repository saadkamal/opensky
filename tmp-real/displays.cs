using System;
using System.Runtime.InteropServices;
public static class Displays {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public ushort dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra;
    public uint dmFields; public int x, y; public uint orientation, fixedOutput;
    public short color, duplex, yres, tt, collate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public ushort logPixels; public uint bits, width, height, flags, frequency;
    public uint a, b, c, d, e, f, g, h;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsW(string n, int m, ref DEVMODE d);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsExW(string n, ref DEVMODE d, IntPtr h, uint f, IntPtr p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsExW")] static extern int Apply(string n, IntPtr d, IntPtr h, uint f, IntPtr p);
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint f, out uint p, out uint m);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint f, ref uint p, byte[] paths, ref uint m, byte[] modes, IntPtr t);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(byte[] b);
  [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(byte[] b);
  public static string Place(string name, int x, int y, bool primary) {
    var d = new DEVMODE(); d.dmSize = (ushort)Marshal.SizeOf(typeof(DEVMODE));
    if (!EnumDisplaySettingsW(name, -1, ref d)) return name + " has no mode";
    d.x = x; d.y = y; d.dmFields = 0x20;
    return name + " place " + ChangeDisplaySettingsExW(name, ref d, IntPtr.Zero, 0x10000001u | (primary ? 0x10u : 0u), IntPtr.Zero);
  }
  public static string Size(string name, uint w, uint h) {
    var d = new DEVMODE(); d.dmSize = (ushort)Marshal.SizeOf(typeof(DEVMODE));
    if (!EnumDisplaySettingsW(name, -1, ref d)) return name + " has no mode";
    d.width = w; d.height = h; d.dmFields = 0x80000 | 0x100000;
    return name + " size " + ChangeDisplaySettingsExW(name, ref d, IntPtr.Zero, 0, IntPtr.Zero);
  }
  public static string Detach(string name) {
    var d = new DEVMODE(); d.dmSize = (ushort)Marshal.SizeOf(typeof(DEVMODE));
    d.dmFields = 0x20 | 0x80000 | 0x100000;
    return name + " detach " + ChangeDisplaySettingsExW(name, ref d, IntPtr.Zero, 0x10000001u, IntPtr.Zero);
  }
  public static int Commit() { return Apply(null, IntPtr.Zero, IntPtr.Zero, 0, IntPtr.Zero); }
  static byte[] Packet(int type, int size, byte[] paths, int at) {
    var b = new byte[size];
    BitConverter.GetBytes(type).CopyTo(b, 0); BitConverter.GetBytes(size).CopyTo(b, 4);
    Array.Copy(paths, at, b, 8, 12); return b;
  }
  public static string Scale(string name, int percent) {
    int[] steps = { 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500 };
    uint p, m; GetDisplayConfigBufferSizes(2, out p, out m);
    var paths = new byte[72 * p]; var modes = new byte[64 * m];
    int r = QueryDisplayConfig(2, ref p, paths, ref m, modes, IntPtr.Zero);
    if (r != 0) return "query " + r;
    for (int i = 0; i < p; i++) {
      var n = Packet(1, 84, paths, i * 72); DisplayConfigGetDeviceInfo(n);
      if (System.Text.Encoding.Unicode.GetString(n, 20, 64).TrimEnd('\0') != name) continue;
      var g = Packet(-3, 32, paths, i * 72); int e = DisplayConfigGetDeviceInfo(g);
      int min = BitConverter.ToInt32(g, 20), cur = BitConverter.ToInt32(g, 24), max = BitConverter.ToInt32(g, 28);
      var s = Packet(-4, 24, paths, i * 72);
      BitConverter.GetBytes(Array.IndexOf(steps, percent) + min).CopyTo(s, 20);
      return name + " scale get " + e + " min " + min + " cur " + cur + " max " + max + " set " + DisplayConfigSetDeviceInfo(s);
    }
    return name + " not found";
  }
}
