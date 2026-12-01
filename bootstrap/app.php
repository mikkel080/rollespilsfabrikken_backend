<?php

use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Exceptions\PostTooLargeException;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Ramsey\Uuid\Exception\InvalidUuidStringException;
use Symfony\Component\HttpKernel\Exception\AccessDeniedHttpException;
use Symfony\Component\HttpKernel\Exception\MethodNotAllowedHttpException;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        // Same limit as Laravel 7's 'throttle:60,1' in the api group (per user, else per IP).
        $middleware->throttleApi('60,1');
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        // The JSON error contract of the legacy App\Exceptions\Handler (CLAUDE.md §3).
        // Laravel 11+ converts ModelNotFound/Authorization exceptions before these callbacks
        // run, so the original exception is read from getPrevious().
        $denied = fn () => response()->json(['message' => 'You do not have the rights to perform this action'], 403);

        $exceptions->render(function (NotFoundHttpException $e, Request $request) {
            $previous = $e->getPrevious();
            if (! $previous instanceof ModelNotFoundException || ! $request->wantsJson()) {
                return null;
            }
            // "App\Models\PasswordReset" -> "Password Reset not found"
            $words = preg_split('/(?=[A-Z])/', Str::replaceFirst('App\\Models\\', '', $previous->getModel()));
            $words = array_filter($words, fn ($w) => $w !== '');

            return response()->json(['message' => implode(' ', $words).' not found'], 404);
        });

        $exceptions->render(function (AccessDeniedHttpException $e, Request $request) use ($denied) {
            if ($e->getPrevious() instanceof AuthorizationException || $request->wantsJson()) {
                return $denied();
            }

            return null;
        });

        $exceptions->render(function (PostTooLargeException $e) {
            if (ob_get_level() > 0) {
                ob_end_clean();
            }

            return response()->json(['message' => 'That file is too large, max size: '.ini_get('upload_max_filesize')], 422);
        });

        $exceptions->render(fn (InvalidUuidStringException $e) => response()->json(
            ['message' => 'That uuid is not properly formatted or invalid'],
            422,
        ));

        // Laravel 10+ added text to these messages; keep the Laravel 7 wording.
        // Unknown route: Laravel 7 returned an empty message.
        $exceptions->render(function (NotFoundHttpException $e, Request $request) {
            if ($e->getPrevious() === null && $request->expectsJson()
                && str_starts_with($e->getMessage(), 'The route ')) {
                return response()->json(['message' => ''], 404);
            }

            return null;
        });
        $exceptions->render(function (MethodNotAllowedHttpException $e, Request $request) {
            if (! $request->expectsJson()) {
                return null;
            }
            $allowed = $e->getHeaders()['Allow'] ?? '';

            return response()->json([
                'message' => sprintf('The %s method is not supported for this route. Supported methods: %s.', $request->method(), $allowed),
            ], 405, $e->getHeaders());
        });

        // Laravel 10+ puts the first error in "message"; Laravel 7 always said this.
        $exceptions->render(function (ValidationException $e, Request $request) {
            if (! $request->expectsJson()) {
                return null;
            }

            return response()->json(['message' => 'The given data was invalid.', 'errors' => $e->errors()], $e->status);
        });
    })->create();
