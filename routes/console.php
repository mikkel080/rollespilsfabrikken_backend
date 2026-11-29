<?php

use Illuminate\Support\Facades\Schedule;

// Production runs `php artisan schedule:run` from cron every minute. This drains the
// database queue (queued notifications) exactly as App\Console\Kernel did in Laravel 7.
Schedule::command('queue:work --tries=3 --stop-when-empty')->everyMinute();
