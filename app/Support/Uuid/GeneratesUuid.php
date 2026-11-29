<?php

namespace App\Support\Uuid;

use Illuminate\Contracts\Support\Arrayable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Arr;
use Illuminate\Support\Str;
use Ramsey\Uuid\Exception\InvalidUuidStringException;
use Ramsey\Uuid\Uuid;

/**
 * Generates a v4 uuid in the `uuid` column on create and provides the whereUuid() scope.
 *
 * Same behaviour as Dyrynda\Database\Support\GeneratesUuid (laravel-model-uuid v6) as used
 * here: v4 only, single `uuid` column. whereUuid() throws InvalidUuidStringException for
 * malformed input, which the exception handler turns into a 422 (CLAUDE.md §3).
 */
trait GeneratesUuid
{
    public static function bootGeneratesUuid(): void
    {
        static::creating(function ($model) {
            $column = $model->uuidColumn();
            $uuid = Uuid::uuid4();

            if (isset($model->attributes[$column])) {
                try {
                    $uuid = Uuid::fromString(strtolower($model->attributes[$column]));
                } catch (InvalidUuidStringException $e) {
                    $uuid = Uuid::fromBytes($model->attributes[$column]);
                }
            }

            $model->{$column} = strtolower($uuid->toString());
        });
    }

    public function uuidColumn(): string
    {
        return 'uuid';
    }

    public function scopeWhereUuid($query, $uuid, $uuidColumn = null): Builder
    {
        $column = $this->uuidColumn();
        $uuids = array_map(fn ($value) => Str::lower($value), Arr::wrap($uuid));

        if ($this->isClassCastable($column)) {
            $uuids = $this->bytesFromUuid($uuids);
        }

        return $query->whereIn($column, $uuids);
    }

    protected function bytesFromUuid(array|Arrayable $uuids): array
    {
        $bytes = [];
        foreach ($uuids as $uuid) {
            $bytes[] = Uuid::fromString($uuid)->getBytes();
        }

        return $bytes;
    }
}
