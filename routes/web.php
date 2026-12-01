<?php

use Illuminate\Support\Facades\Route;

// The SPA shell (built frontend index.html pasted into welcome.blade.php at deploy time).
Route::get('/', function () {
    return view('welcome');
});
