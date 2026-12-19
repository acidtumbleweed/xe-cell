<?php

namespace App;

use Phpxe\Desktop\Desktop;

/**
 * Workbook files on disk: open and save through the desktop's own dialogs (or at a path the page already knows,
 * such as a recent file), and the list of recent files. Every path is absolute and ends in .cells (or the older
 * .xecell), or .csv; it comes
 * from a dialog, the recent list or a file the app was asked to open, never from anything typed into the page.
 */
final class Files
{
    /** The file kinds this app reads and writes, with their dialog labels. */
    public const KINDS = ['cells' => 'xe-cell workbook', 'csv' => 'Comma-separated text'];
    /** Older extensions still read (and written back to, when a file has one): extension => the kind it is. */
    public const OLDER = ['xecell' => 'cells'];
    public const RECENT_MAX = 12;
    public const MAX_BYTES = 64 * 1024 * 1024;

    private string $recentFile;

    public function __construct(private string $dataDir, private bool $desktop)
    {
        $this->recentFile = rtrim($dataDir, '/\\') . '/recent.json';
    }

    /** The app's files: in the desktop's data folder, or storage/ next to the code when run with php -S. */
    public static function Make(): self
    {
        $desktop = Desktop::IsDesktop();
        return new self($desktop ? Desktop::DataDir() : dirname(__DIR__) . '/storage', $desktop);
    }

    /** Answers one API call: [status, body]. $body = the request's JSON (POST) or [] (GET). */
    public function Handle(string $path, string $method, array $body): array
    {
        $answer = match (true) {
            $path === '/api/file/recent' && $method === 'GET' => ['recent' => $this->Recent()],
            $path === '/api/file/open' && $method === 'POST' => $this->Open(self::Text($body['path'] ?? null)),
            $path === '/api/file/save' && $method === 'POST' => $this->Save(self::Text($body['path'] ?? null), (string)self::Text($body['name'] ?? ''), (string)self::Text($body['kind'] ?? ''), (string)self::Text($body['text'] ?? '')),
            $path === '/api/file/forget' && $method === 'POST' => $this->Forget(self::Text($body['path'] ?? null)),
            default => null,
        };
        if ($answer === null) return [404, ['error' => 'Not found.']];
        return [isset($answer['error']) ? 422 : 200, $answer];
    }

    /** Opens a file: the one given, else one chosen in a dialog. path/name/kind/text, or cancelled, or error. */
    public function Open(?string $path): array
    {
        if ($path === null || $path === '')
        {
            if (!$this->desktop) return ['error' => 'Choosing a file here needs the desktop app.'];
            $path = Desktop::OpenFile(['title' => 'Open a workbook', 'filters' => [self::Filter(array_keys(self::KINDS), true)]]);
            if ($path === null) return ['cancelled' => true];
        }
        $problem = self::Check($path, true);
        if ($problem !== null) return ['error' => $problem];
        $size = filesize($path);
        if ($size === false || $size > self::MAX_BYTES) return ['error' => basename($path) . ' is too big to open here (over 64 MB).'];
        $text = file_get_contents($path);
        if ($text === false) return ['error' => 'Couldn’t read ' . basename($path) . '.'];
        $kind = self::KindOf($path);
        if ($kind === 'cells' && !is_array(json_decode($text, true))) return ['error' => basename($path) . ' isn’t an xe-cell workbook.'];
        $this->Remember($path);
        return ['path' => $path, 'name' => basename($path), 'kind' => $kind, 'text' => $text];
    }

    /** Saves text as a file: at the path given, else where a dialog says (suggesting $name). path/name/kind, cancelled, or error. */
    public function Save(?string $path, string $name, string $kind, string $text): array
    {
        if (!isset(self::KINDS[$kind])) return ['error' => 'That kind of file isn’t known here.'];
        if ($path === null || $path === '')
        {
            if (!$this->desktop) return ['error' => 'Choosing where to save needs the desktop app.'];
            $path = Desktop::SaveFile(['title' => 'Save the workbook', 'name' => self::SafeName($name, $kind), 'filters' => [self::Filter([$kind])]]);
            if ($path === null) return ['cancelled' => true];
            if (self::KindOf($path) === null) $path .= '.' . $kind;
        }
        if (self::KindOf($path) !== $kind) return ['error' => 'The file name has to end in .' . $kind . '.'];
        $problem = self::Check($path, false);
        if ($problem !== null) return ['error' => $problem];
        if ($kind === 'cells' && !is_array(json_decode($text, true))) return ['error' => 'Nothing to save: that isn’t a workbook.'];
        if (!self::WriteAtomic($path, $text)) return ['error' => 'Couldn’t write ' . basename($path) . '.'];
        $this->Remember($path);
        return ['path' => $path, 'name' => basename($path), 'kind' => $kind];
    }

    /** The recent files that still exist, newest first: [{path, name, at}]. */
    public function Recent(): array
    {
        $list = is_file($this->recentFile) ? json_decode((string)file_get_contents($this->recentFile), true) : null;
        $out = [];
        foreach (is_array($list) ? $list : [] as $e)
        {
            if (!is_array($e) || !is_string($e['path'] ?? null) || !is_file($e['path'])) continue;
            $out[] = ['path' => $e['path'], 'name' => basename($e['path']), 'at' => (int)($e['at'] ?? 0)];
        }
        return $out;
    }

    /** Takes one file off the recent list, or all of them. */
    public function Forget(?string $path): array
    {
        $keep = $path === null || $path === '' ? [] : array_values(array_filter($this->Recent(), fn(array $e) => $e['path'] !== $path));
        $this->WriteRecent($keep);
        return ['recent' => $keep];
    }

    private function Remember(string $path): void
    {
        $list = array_values(array_filter($this->Recent(), fn(array $e) => $e['path'] !== $path));
        array_unshift($list, ['path' => $path, 'name' => basename($path), 'at' => time()]);
        $this->WriteRecent(array_slice($list, 0, self::RECENT_MAX));
    }

    private function WriteRecent(array $list): void
    {
        if (!is_dir($this->dataDir)) @mkdir($this->dataDir, 0775, true);
        @file_put_contents($this->recentFile, json_encode($list, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    }

    /** Why a path can't be used, or null. */
    public static function Check(string $path, bool $mustExist): ?string
    {
        if (str_contains($path, "\0") || !self::IsAbsolute($path)) return 'That isn’t a file path this app can use.';
        if (self::KindOf($path) === null) return 'Only .cells workbooks (or older .xecell ones) and .csv files open here.';
        if ($mustExist) return is_file($path) && is_readable($path) ? null : 'There’s no file at ' . $path . '.';
        if (file_exists($path) && !is_file($path)) return $path . ' isn’t a file.';
        if (!is_dir(dirname($path))) return 'The folder ' . dirname($path) . ' doesn’t exist.';
        return null;
    }

    public static function IsAbsolute(string $path): bool
    {
        return str_starts_with($path, '/') || (bool)preg_match('#^[A-Za-z]:[\\\\/]#', $path) || str_starts_with($path, '\\\\');
    }

    /** cells | csv | null, by the file's extension (an older .xecell is a cells file). */
    public static function KindOf(string $path): ?string
    {
        $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
        return self::KINDS[$ext] ?? false ? $ext : (self::OLDER[$ext] ?? null);
    }

    /** A file name a dialog can suggest: no folders, no control characters, the right extension. */
    public static function SafeName(string $name, string $kind): string
    {
        $base = preg_replace('/[\x00-\x1f\/\\\\:*?"<>|]+/', ' ', $name) ?? '';
        $base = trim(preg_replace('/\.(cells|xecell|csv)$/i', '', trim($base)) ?? '', " .\t");
        if ($base === '') $base = 'Book1';
        return $base . '.' . $kind;
    }

    /** A dialog filter for some kinds; $older = the older extensions of those kinds too (opening, never saving). */
    private static function Filter(array $kinds, bool $older = false): array
    {
        $exts = $kinds;
        if ($older) foreach (self::OLDER as $ext => $kind) if (in_array($kind, $kinds, true)) $exts[] = $ext;
        return ['name' => count($kinds) === 1 ? self::KINDS[$kinds[0]] : 'Spreadsheets', 'extensions' => $exts];
    }

    /** Writes next to the file and renames into place, so a crash never leaves half a file. */
    private static function WriteAtomic(string $path, string $text): bool
    {
        $tmp = $path . '.' . bin2hex(random_bytes(4)) . '.tmp';
        if (@file_put_contents($tmp, $text) !== strlen($text)) { @unlink($tmp); return false; }
        if (!@rename($tmp, $path)) { @unlink($tmp); return false; }
        return true;
    }

    private static function Text(mixed $v): ?string
    {
        return is_string($v) ? $v : (is_int($v) || is_float($v) ? (string)$v : null);
    }
}
