<?php

/*
 * xe-cell's front controller: the spreadsheet page, the small file API behind the File menu and the assistant's
 * endpoint (xe-agent). It runs the same in
 * phpxe-desktop (its own window, with the OS's file dialogs) and on any web server (php -S: files open and save by
 * path, choosing them is the browser's job). The calculation and the grid run in the page.
 */

use Acidtumbleweed\Phpxe\Assembly\AssemblyLoader;
use Acidtumbleweed\Phpxe\Assembly\Pipeline\Import\PhpImporter;
use App\Assistant;
use App\Files;

$path = (string)parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);

// PHP's built-in server hands every request to this file: let it serve the files in public/ itself.
if (PHP_SAPI === 'cli-server' && $path !== '/' && !str_ends_with($path, '.php') && is_file(__DIR__ . $path))
{
    return false;
}

require __DIR__ . '/../vendor/autoload.php';

if (str_starts_with($path, '/api/'))
{
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    $method = (string)($_SERVER['REQUEST_METHOD'] ?? 'GET');
    $body = [];
    if ($method === 'POST')
    {
        // Changes come from this app's own page only: a header no form can send, from this computer.
        $host = (string)preg_replace('/:\d+$/', '', strtolower((string)($_SERVER['HTTP_HOST'] ?? '')));
        if (($_SERVER['HTTP_X_XE_CELL'] ?? '') !== '1' || !in_array($host, ['127.0.0.1', 'localhost', '[::1]'], true))
        {
            http_response_code(403);
            echo json_encode(['error' => 'Not allowed.']);
            exit;
        }
        $body = json_decode((string)file_get_contents('php://input'), true);
        $body = is_array($body) ? $body : [];
    }
    // /api/file/* = the File menu; /api/assistant = the assistant (xe-agent); anything else = 404 from the assistant's router.
    [$status, $answer] = str_starts_with($path, '/api/file/') ? Files::Make()->Handle($path, $method, $body) : Assistant::Make()->Handle($path, $method, $body);
    http_response_code($status);
    echo json_encode($answer, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

if ($path !== '/' && $path !== '/index.php')
{
    // Static files (js/, app.css) are served by the web server; anything else isn't here.
    http_response_code(404);
    echo 'Not found';
    exit;
}

$loader = new AssemblyLoader(__DIR__ . '/../build', new PhpImporter());
$loader->Context('index')->Execute();
