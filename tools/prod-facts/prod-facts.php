<?php
/**
 * Phase 0.2 production fact-finder (READ-ONLY).
 *
 * Upload this file to the server and run it from the Laravel project root:
 *     php prod-facts.php > prod-facts.txt
 * Then delete the script from the server. Send prod-facts.txt back.
 *
 * It never prints secrets: APP_KEY, passwords and tokens are only reported as present/absent.
 * The only "write" it does is none: every DB query is a SELECT. The single
 * encrypted file it opens is decrypted in memory to prove APP_KEY matches; contents are not printed.
 */

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

$root = getcwd();
if (!file_exists($root . '/artisan')) {
    fwrite(STDERR, "Run this from the Laravel project root (the folder containing 'artisan').\n");
    exit(1);
}

require $root . '/vendor/autoload.php';
$app = require $root . '/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

function section($title) { echo "\n=== {$title} ===\n"; }
function line($k, $v) { echo str_pad($k, 38) . ': ' . (is_bool($v) ? ($v ? 'yes' : 'no') : (string) $v) . "\n"; }
function safe(callable $fn, $fallback = 'ERROR') {
    try { return $fn(); } catch (\Throwable $e) { return $fallback . ' (' . get_class($e) . ': ' . $e->getMessage() . ')'; }
}

section('PHP');
line('PHP_VERSION', PHP_VERSION);
line('SAPI (cli here; web may differ)', PHP_SAPI);
foreach (['imagick', 'gd', 'pdo_mysql', 'mysqlnd', 'fileinfo', 'mbstring', 'openssl', 'zip', 'intl', 'bcmath', 'redis', 'sodium'] as $ext) {
    line("ext $ext", extension_loaded($ext));
}
foreach (['upload_max_filesize', 'post_max_size', 'memory_limit', 'max_execution_time', 'date.timezone'] as $ini) {
    line("ini $ini", ini_get($ini));
}
if (extension_loaded('imagick')) {
    line('Imagick version', safe(fn () => \Imagick::getVersion()['versionString']));
}

section('Laravel config (non-secret)');
line('laravel/framework', app()->version());
line('app.env', config('app.env'));
line('app.debug', (bool) config('app.debug'));
line('app.url', config('app.url'));
line('app.timezone', config('app.timezone'));
line('app.cipher', config('app.cipher'));
line('APP_KEY set', !empty(config('app.key')));
line('APP_KEY starts with base64:', substr((string) config('app.key'), 0, 7) === 'base64:'); // PHP 7.4-safe
line('database.default', config('database.default'));
line('mysql.timezone', var_export(config('database.connections.mysql.timezone'), true));
line('mysql emulate prepares', var_export(config('database.connections.mysql.options')[PDO::ATTR_EMULATE_PREPARES] ?? null, true));
line('queue.default', config('queue.default'));
line('scout.driver', config('scout.driver'));
line('scout.queue', var_export(config('scout.queue'), true));
line('mail driver', config('mail.driver') ?? config('mail.default'));
line('mail host', config('mail.host') ?? config('mail.mailers.smtp.host'));
line('mail port', config('mail.port') ?? config('mail.mailers.smtp.port'));
line('mail encryption', var_export(config('mail.encryption') ?? config('mail.mailers.smtp.encryption'), true));
line('mail from', config('mail.from.address'));
line('laravolt avatar driver', config('laravolt.avatar.driver'));
line('filesystems.default', config('filesystems.default'));
line('local disk root', config('filesystems.disks.local.root'));
line('cache.default', config('cache.default'));
line('session.driver', config('session.driver'));
line('sanctum.expiration', var_export(config('sanctum.expiration'), true));

section('Database server');
line('VERSION()', safe(fn () => DB::selectOne('SELECT VERSION() v')->v));
line('@@version_comment', safe(fn () => DB::selectOne('SELECT @@version_comment v')->v));
line('@@global.time_zone', safe(fn () => DB::selectOne('SELECT @@global.time_zone v')->v));
line('@@session.time_zone', safe(fn () => DB::selectOne('SELECT @@session.time_zone v')->v));
line('@@system_time_zone', safe(fn () => DB::selectOne('SELECT @@system_time_zone v')->v));
line('@@sql_mode', safe(fn () => DB::selectOne('SELECT @@sql_mode v')->v));
line('users.uuid column type', safe(fn () => DB::selectOne("SELECT COLUMN_TYPE v FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='uuid'")->v));
line('posts.created_at column type', safe(fn () => DB::selectOne("SELECT COLUMN_TYPE v FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME='posts' AND COLUMN_NAME='created_at'")->v));

section('Row counts');
foreach (['users', 'posts', 'comments', 'forums', 'calendars', 'events', 'event_metas', 'resources', 'event_resources', 'files', 'post_files', 'comment_files', 'roles', 'permissions', 'role_perms', 'user_roles', 'personal_access_tokens', 'password_resets', 'security_questions', 'jobs', 'failed_jobs', 'migrations'] as $t) {
    line($t, safe(fn () => DB::table($t)->count()));
}
line('users super_user=1', safe(fn () => DB::table('users')->where('super_user', 1)->count()));
line('users banned (deleted_at set)', safe(fn () => DB::table('users')->whereNotNull('deleted_at')->count()));
line('users not activated', safe(fn () => DB::table('users')->where('active', 0)->count()));
line('posts locked', safe(fn () => DB::table('posts')->where('locked', 1)->count()));
line('event_metas recurring', safe(fn () => DB::table('event_metas')->where('repeat_interval', '!=', 0)->count()));
line('event_metas repeat_interval values', safe(fn () => implode(',', DB::table('event_metas')->distinct()->pluck('repeat_interval')->all())));
line('newest post created_at (raw)', safe(fn () => DB::table('posts')->max('created_at')));
line('newest comment created_at (raw)', safe(fn () => DB::table('comments')->max('created_at')));

section('Migrations');
line('last 3 migrations run', safe(fn () => implode(', ', DB::table('migrations')->orderByDesc('id')->limit(3)->pluck('migration')->all())));
$repoMigrations = array_map(fn ($f) => basename($f, '.php'), glob($root . '/database/migrations/*.php'));
$ran = safe(fn () => DB::table('migrations')->pluck('migration')->all(), []);
if (is_array($ran)) {
    line('migration files on disk', count($repoMigrations));
    line('files not yet run', implode(', ', array_diff($repoMigrations, $ran)) ?: '(none)');
    line('run but file missing', implode(', ', array_diff($ran, $repoMigrations)) ?: '(none)');
}

section('Markdown math usage (decision 3: KaTeX)');
// Block math ($$ ... $$) and inline math ($x$ with no space just inside the dollars).
$block = '\\$\\$';
$inline = '\\$[^ \\t\\r\\n$][^$\\r\\n]*[^ \\t\\r\\n$\\\\]\\$|\\$[^ \\t\\r\\n$\\\\]\\$';
foreach (['posts', 'comments'] as $t) {
    line("$t with \$\$ block math", safe(fn () => DB::table($t)->whereRaw('body REGEXP ?', [$block])->count()));
    line("$t with inline \$..\$ candidates", safe(fn () => DB::table($t)->whereRaw('body REGEXP ?', [$inline])->count()));
    line("$t sample ids (inline)", safe(fn () => implode(',', DB::table($t)->whereRaw('body REGEXP ?', [$inline])->limit(10)->pluck('id')->all()) ?: '(none)'));
}

section('Storage');
$app_ = storage_path('app');
line('storage/app/uploads exists', is_dir($app_ . '/uploads'));
line('files in storage/app/uploads', is_dir($app_ . '/uploads') ? count(glob($app_ . '/uploads/*.dat')) : 0);
line('backslash-named "uploads\\*" files in storage/app', count(glob($app_ . '/uploads\\\\*')));
line('other dirs in storage/app', implode(', ', array_map('basename', glob($app_ . '/*', GLOB_ONLYDIR))));
line('avatar dirs (storage/app/public/avatars)', count(glob($app_ . '/public/avatars/*', GLOB_ONLYDIR)));
line('TNT index files (storage/*.index)', implode(', ', array_map(fn ($f) => basename($f) . ' ' . filesize($f) . 'B', glob(storage_path('*.index')))) ?: '(none)');
$link = public_path('storage');
line('public/storage is symlink', is_link($link));
line('public/storage target', is_link($link) ? readlink($link) : '(n/a)');
line('public/avatars is symlink', is_link(public_path('avatars')));

// Where does a real attachment live, and does APP_KEY decrypt it?
$sample = safe(fn () => DB::table('files')->orderBy('file_size')->first(), null);
if (is_object($sample)) {
    $candidates = ['uploads/' . $sample->saved_name, 'uploads\\' . $sample->saved_name];
    foreach ($candidates as $c) {
        line("exists via Storage: $c", safe(fn () => Storage::exists($c)));
        line("exists on disk: $c", file_exists($app_ . '/' . $c));
    }
    $decrypts = safe(function () use ($sample) {
        $raw = Storage::get('uploads\\' . $sample->saved_name) ?? Storage::get('uploads/' . $sample->saved_name);
        decrypt($raw);
        return 'yes';
    }, 'no');
    line('smallest attachment decrypts with APP_KEY', $decrypts);
} else {
    line('files table', 'no rows or not readable');
}

section('public/.htaccess (verbatim)');
echo file_exists(public_path('.htaccess')) ? file_get_contents(public_path('.htaccess')) : "(missing)\n";

section('public/ top-level entries');
echo implode("\n", array_map('basename', glob(public_path('*')))) . "\n";

echo "\nDone. Also run on the server and include the output:\n  crontab -l   (to see whether schedule:run is configured)\n";
