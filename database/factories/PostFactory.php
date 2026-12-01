<?php

namespace Database\Factories;

use App\Models\Post;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<Post>
 */
class PostFactory extends Factory
{
    protected $model = Post::class;

    public function definition(): array
    {
        return [
            'user_id' => fn () => User::query()->inRandomOrder()->value('id') ?? UserFactory::new()->create()->id,
            'forum_id' => 1,
            'title' => $this->faker->text(60),
            'body' => $this->faker->text(400),
        ];
    }

    /** The legacy factory added one comment to each post. */
    public function withComment(): static
    {
        return $this->afterCreating(fn (Post $post) => CommentFactory::new()->create(['post_id' => $post->id]));
    }
}
