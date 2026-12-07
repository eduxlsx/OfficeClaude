// Auxiliares do início com o Windows (compilados pelo scripts/build-exe.mjs com o csc do .NET Framework):
//   /define:LIGAR    -> OfficeClaude-IniciarComWindows.exe: grava HKCU\...\Run\OfficeClaude = "<pasta>\OfficeClaude.exe" --background
//   (sem a definição) -> OfficeClaude-RemoverInicio.exe: apaga essa entrada
// Por usuário, sem pedir administrador.
using System;
using System.IO;
using System.Windows.Forms;
using Microsoft.Win32;

static class Startup
{
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string Value = "OfficeClaude";

    [STAThread]
    static int Main()
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string exe = Path.Combine(dir, "OfficeClaude.exe");
        try
        {
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKey, true) ?? Registry.CurrentUser.CreateSubKey(RunKey))
            {
#if LIGAR
                if (!File.Exists(exe))
                {
                    MessageBox.Show("O OfficeClaude.exe não está nesta pasta:\n" + dir, "OfficeClaude", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
                key.SetValue(Value, "\"" + exe + "\" --background");
                MessageBox.Show("Pronto: o OfficeClaude vai iniciar junto com o Windows.", "OfficeClaude", MessageBoxButtons.OK, MessageBoxIcon.Information);
#else
                bool had = key.GetValue(Value) != null;
                if (had) key.DeleteValue(Value);
                MessageBox.Show(had ? "Pronto: o OfficeClaude não inicia mais com o Windows." : "O OfficeClaude já não iniciava com o Windows.", "OfficeClaude", MessageBoxButtons.OK, MessageBoxIcon.Information);
#endif
            }
            return 0;
        }
        catch (Exception e)
        {
            MessageBox.Show("Não deu certo: " + e.Message, "OfficeClaude", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
