<?php

/*
 * Hello's front controller. It runs the same in phpxe-desktop (its own window) and on any web server (php -S): the
 * desktop parts only show when Desktop::IsDesktop().
 */

use Acidtumbleweed\Phpxe\Assembly\AssemblyLoader;
use Acidtumbleweed\Phpxe\Assembly\Pipeline\Import\PhpImporter;
use Phpxe\Desktop\Desktop;

require __DIR__ . '/../vendor/autoload.php';

$desktop = Desktop::IsDesktop();
$dataDir = $desktop ? Desktop::DataDir() : __DIR__ . '/../storage';
@mkdir($dataDir, 0775, true);
$notesFile = $dataDir . '/notes.txt';
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
$message = '';

session_start();
if ($_SERVER['REQUEST_METHOD'] === 'POST')
{
    $notes = (string)($_POST['notes'] ?? '');
    if ($path === '/save')
    {
        file_put_contents($notesFile, $notes);
        $_SESSION['message'] = 'Saved.';
    }
    elseif ($path === '/import' && $desktop)
    {
        $file = Desktop::OpenFile(['title' => 'Open a text file', 'filters' => [['name' => 'Text', 'extensions' => ['txt', 'md']]]]);
        if ($file !== null)
        {
            file_put_contents($notesFile, (string)file_get_contents($file));
            $_SESSION['message'] = 'Opened ' . basename($file) . '.';
        }
    }
    elseif ($path === '/export' && $desktop)
    {
        $file = Desktop::SaveFile(['title' => 'Save the notes', 'name' => 'notes.txt']);
        if ($file !== null)
        {
            file_put_contents($file, $notes);
            $_SESSION['message'] = 'Saved as ' . $file . '.';
            Desktop::Notify('Notes saved', basename($file));
        }
    }
    header('Location: /', true, 303);
    exit;
}
$message = $_SESSION['message'] ?? '';
unset($_SESSION['message']);

$loader = new AssemblyLoader(__DIR__ . '/../build', new PhpImporter());
$ctx = $path === '/about' ? $loader->Context('about') : $loader->Context('index');
$ctx->Set('desktop', $desktop)
    ->Set('php', PHP_VERSION)
    ->Set('dataDir', $dataDir)
    ->Set('notesFile', $notesFile)
    ->Set('notes', is_file($notesFile) ? (string)file_get_contents($notesFile) : '')
    ->Set('message', $message)
    ->Execute();
