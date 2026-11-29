<?php

/*
 * CORS for the API (built-in HandleCors middleware; replaces the old App\Http\Middleware\Cors).
 *
 * Laravel 7 sent "Access-Control-Allow-Origin: *" on every response. In production the SPA is
 * served from the same origin, so CORS is only needed for local development
 * (frontend dev server on :8080 -> API on :8000).
 *
 * NOTE: this port keeps '*' as the default for parity. Decision 5 (restrict to the prod
 * origin) is applied separately via CORS_ALLOWED_ORIGINS.
 */
return [
    'paths' => ['api/*'],

    'allowed_methods' => ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],

    'allowed_origins' => array_values(array_filter(array_map('trim', explode(',', env('CORS_ALLOWED_ORIGINS', '*'))))),

    'allowed_origins_patterns' => [],

    'allowed_headers' => ['X-Requested-With', 'Content-Type', 'X-Token-Auth', 'Authorization', 'Accept'],

    'exposed_headers' => [],

    'max_age' => 0,

    'supports_credentials' => false,
];
