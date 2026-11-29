<?php

namespace Database\Factories;

use App\Models\Forum;
use App\Models\Obj;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * Creating a Forum makes ForumObserver add its 5 permission levels.
 *
 * @extends Factory<Forum>
 */
class ForumFactory extends Factory
{
    protected $model = Forum::class;

    public function definition(): array
    {
        return [
            'title' => $this->faker->streetName(),
            'description' => $this->faker->text(200),
            'colour' => $this->faker->hexColor(),
            'obj_id' => fn () => Obj::create(['type' => 'forum'])->id,
        ];
    }

    /** The legacy factory always added one post (with one comment) to each forum. */
    public function withPost(): static
    {
        return $this->afterCreating(fn (Forum $forum) => PostFactory::new()->withComment()->create(['forum_id' => $forum->id]));
    }
}
