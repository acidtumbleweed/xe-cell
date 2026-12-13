<?php

/*
 * xe-cell's front controller: the spreadsheet page. It runs the same in phpxe-desktop (its own window) and on any
 * web server (php -S). The calculation and the grid run in the page; files will come through here.
 */

use Acidtumbleweed\Phpxe\Assembly\AssemblyLoader;
use Acidtumbleweed\Phpxe\Assembly\Pipeline\Import\PhpImporter;

$path = (string)parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);

// PHP's built-in server hands every request to this file: let it serve the files in public/ itself.
if (PHP_SAPI === 'cli-server' && $path !== '/' && !str_ends_with($path, '.php') && is_file(__DIR__ . $path))
{
    return false;
}

require __DIR__ . '/../vendor/autoload.php';

if ($path !== '/' && $path !== '/index.php')
{
    // Static files (js/, app.css) are served by the web server; anything else isn't here.
    http_response_code(404);
    echo 'Not found';
    exit;
}

$loader = new AssemblyLoader(__DIR__ . '/../build', new PhpImporter());
$loader->Context('index')->Execute();
