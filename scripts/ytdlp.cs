// Sada-e-Dil's yt-dlp launcher for Windows.
//
// LavaSrc launches the configured yt-dlp path with ProcessBuilder. On Windows,
// Java routes .cmd/.bat files through cmd.exe, which then splits any argument
// at '&' — so a YouTube URL like "...watch?v=X&list=Y" never reaches yt-dlp
// intact. This compiled shim is a real executable: every argument is passed
// through byte-for-byte, no cmd.exe involved.
//
// Built automatically by host-local.mjs (csc.exe ships with Windows).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;

static class YtdlpShim
{
    // Standard Windows command-line quoting (CommandLineToArgvW rules), so
    // arguments containing spaces, quotes or trailing backslashes survive.
    static string Quote(string arg)
    {
        if (arg.Length == 0) return "\"\"";
        var sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\')
            {
                backslashes++;
                sb.Append(c);
            }
            else if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
            }
            else
            {
                backslashes = 0;
                sb.Append(c);
            }
        }
        if (backslashes > 0) sb.Append('\\', backslashes);
        sb.Append('"');
        return sb.ToString();
    }

    static string FindPython()
    {
        string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string[] candidates =
        {
            Path.Combine(localAppData, "Programs", "Python", "Python312", "python.exe"),
            Path.Combine(localAppData, "Programs", "Python", "Python313", "python.exe"),
            Path.Combine(localAppData, "Programs", "Python", "Python314", "python.exe"),
            Path.Combine(localAppData, "Python", "pythoncore-3.14-64", "python.exe"),
        };
        foreach (string candidate in candidates)
        {
            if (File.Exists(candidate)) return candidate;
        }
        // Fall back to whatever "python" resolves to on PATH.
        try
        {
            var psi = new ProcessStartInfo("cmd.exe", "/c where python")
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                CreateNoWindow = true,
            };
            using (var process = Process.Start(psi))
            {
                string output = process.StandardOutput.ReadToEnd();
                process.WaitForExit();
                foreach (string line in output.Split('\n'))
                {
                    string trimmed = line.Trim();
                    if (trimmed.EndsWith("python.exe", StringComparison.OrdinalIgnoreCase) && File.Exists(trimmed))
                        return trimmed;
                }
            }
        }
        catch
        {
            // no python on PATH
        }
        return null;
    }

    static string FindOnPath(string exeName)
    {
        string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string dir in pathEnv.Split(';'))
        {
            string trimmed = dir.Trim().Trim('"');
            if (trimmed.Length == 0) continue;
            try
            {
                string candidate = Path.Combine(trimmed, exeName);
                if (File.Exists(candidate)) return candidate;
            }
            catch
            {
                // malformed PATH entry
            }
        }
        return null;
    }

    static string FindNode()
    {
        string onPath = FindOnPath("node.exe");
        if (onPath != null) return onPath;
        string[] candidates =
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe"),
        };
        foreach (string candidate in candidates)
        {
            if (File.Exists(candidate)) return candidate;
        }
        try
        {
            var psi = new ProcessStartInfo("cmd.exe", "/c where node")
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                CreateNoWindow = true,
            };
            using (var process = Process.Start(psi))
            {
                string output = process.StandardOutput.ReadToEnd();
                process.WaitForExit();
                foreach (string line in output.Split('\n'))
                {
                    string trimmed = line.Trim();
                    if (trimmed.EndsWith("node.exe", StringComparison.OrdinalIgnoreCase) && File.Exists(trimmed))
                        return trimmed;
                }
            }
        }
        catch
        {
            // no node on PATH
        }
        return null;
    }

    static int Main(string[] args)
    {
        string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
        string zipapp = Path.Combine(root, ".tools", "yt-dlp-py");
        string standalone = Path.Combine(root, ".tools", "bin", "yt-dlp.exe");
        string wrapper = Path.Combine(root, "scripts", "ytdlp-run.mjs");

        string program;
        List<string> leading = new List<string>();
        string python = FindPython();
        string node = FindNode();
        if (node != null && File.Exists(wrapper))
        {
            // scripts/ytdlp-run.mjs caches lookups and warms playback so the
            // engine never waits 5-16s for yt-dlp when a track starts.
            program = node;
            leading.Add(wrapper);
        }
        else if (python != null && File.Exists(zipapp))
        {
            program = python;
            leading.Add(zipapp);
        }
        else if (File.Exists(standalone))
        {
            program = standalone;
        }
        else
        {
            program = "yt-dlp";
        }

        var sb = new StringBuilder();
        foreach (string arg in leading)
        {
            if (sb.Length > 0) sb.Append(' ');
            sb.Append(Quote(arg));
        }
        foreach (string arg in args)
        {
            if (sb.Length > 0) sb.Append(' ');
            sb.Append(Quote(arg));
        }

        var psi = new ProcessStartInfo
        {
            FileName = program,
            Arguments = sb.ToString(),
            UseShellExecute = false,
        };
        using (var child = Process.Start(psi))
        {
            if (child == null) return 1;
            child.WaitForExit();
            return child.ExitCode;
        }
    }
}
