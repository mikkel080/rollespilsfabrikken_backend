<?php

namespace Database\Factories;

use App\Models\Comment;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<Comment>
 */
class CommentFactory extends Factory
{
    protected $model = Comment::class;

    public function definition(): array
    {
        return [
            'user_id' => fn () => User::query()->inRandomOrder()->value('id') ?? UserFactory::new()->create()->id,
            'post_id' => 1,
            'parent_id' => null,
            'body' => $this->faker->text(),
        ];
    }
}
