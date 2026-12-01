<?php

namespace App\Support\Uuid;

use Illuminate\Contracts\Database\Eloquent\CastsAttributes;
use Ramsey\Uuid\Uuid;

/**
 * Stores a uuid string as BINARY(16) (RFC 4122 byte order, ramsey getBytes()).
 *
 * Drop-in replacement for Dyrynda\Database\Casts\EfficientUuid (laravel-efficient-uuid v4,
 * abandoned). Must stay byte-compatible: production data was written by that package.
 */
class EfficientUuid implements CastsAttributes
{
    public function get($model, string $key, $value, array $attributes): ?string
    {
        if ($value === null || trim($value) === '') {
            return null;
        }

        return Uuid::fromBytes($value)->toString();
    }

    public function set($model, string $key, $value, array $attributes): ?array
    {
        if ($value === null || trim($value) === '') {
            return null;
        }

        return [$key => Uuid::fromString(strtolower($value))->getBytes()];
    }
}
