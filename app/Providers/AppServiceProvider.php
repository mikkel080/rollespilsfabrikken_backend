<?php

namespace App\Providers;

use App\Models\Calendar;
use App\Models\Comment;
use App\Models\Event;
use App\Models\File;
use App\Models\Forum;
use App\Models\Obj;
use App\Models\Permission;
use App\Models\Post;
use App\Models\Resource;
use App\Models\Role;
use App\Models\RolePerm;
use App\Models\SecurityQuestion;
use App\Models\User;
use App\Observers\CalendarObserver;
use App\Observers\EventObserver;
use App\Observers\ForumObserver;
use App\Observers\PermissionObserver;
use App\Observers\RoleObserver;
use App\Observers\UserObserver;
use App\Policies\CalendarPolicy;
use App\Policies\CommentPolicy;
use App\Policies\EventPolicy;
use App\Policies\ForumPolicy;
use App\Policies\PermissionPolicy;
use App\Policies\PostPolicy;
use App\Policies\ResourcePolicy;
use App\Policies\RolePermPolicy;
use App\Policies\RolePolicy;
use App\Policies\SecurityQuesitonPolicy;
use App\Policies\UserPolicy;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Policies are registered explicitly: two of them (SecurityQuesitonPolicy [sic],
     * RolePermPolicy) don't follow the naming that policy auto-discovery needs.
     */
    private const POLICIES = [
        Forum::class            => ForumPolicy::class,
        Post::class             => PostPolicy::class,
        Calendar::class         => CalendarPolicy::class,
        Event::class            => EventPolicy::class,
        Comment::class          => CommentPolicy::class,
        Permission::class       => PermissionPolicy::class,
        Role::class             => RolePolicy::class,
        RolePerm::class         => RolePermPolicy::class,
        User::class             => UserPolicy::class,
        SecurityQuestion::class => SecurityQuesitonPolicy::class,
        Resource::class         => ResourcePolicy::class,
    ];

    /**
     * Route parameters resolved by uuid. A missing row resolves to null here (as in Laravel 7);
     * implicit binding then raises the "<Model> not found" 404.
     */
    private const UUID_BINDINGS = [
        'calendar'         => Calendar::class,
        'comment'          => Comment::class,
        'event'            => Event::class,
        'forum'            => Forum::class,
        'obj'              => Obj::class,
        'permission'       => Permission::class,
        'post'             => Post::class,
        'role'             => Role::class,
        'user'             => User::class,
        'securityQuestion' => SecurityQuestion::class,
        'file'             => File::class,
        'resource'         => Resource::class,
    ];

    public function register(): void
    {
        // Column type used by the original migrations (dyrynda/laravel-efficient-uuid).
        Blueprint::macro('efficientUuid', function (string $column) {
            /** @var Blueprint $this */
            return $this->binary($column, 16, true);
        });
    }

    public function boot(): void
    {
        foreach (self::POLICIES as $model => $policy) {
            Gate::policy($model, $policy);
        }

        Event::observe(EventObserver::class);
        Forum::observe(ForumObserver::class);
        Calendar::observe(CalendarObserver::class);
        Role::observe(RoleObserver::class);
        Permission::observe(PermissionObserver::class);
        User::observe(UserObserver::class);

        Route::pattern('level', '[0-6]+');
        foreach (self::UUID_BINDINGS as $parameter => $model) {
            Route::bind($parameter, fn ($value) => (new $model)->whereUuid($value)->first());
        }
    }
}
