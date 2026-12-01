<?php

namespace Database\Factories;

use App\Models\Event;
use App\Models\EventMeta;
use App\Models\EventSerie;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Support\Carbon;

/**
 * A one-off event (time + length, with its event_metas row), as EventController::store makes them.
 * (The Laravel 7 factory wrote a non-existent `end` column and never worked.)
 *
 * @extends Factory<Event>
 */
class EventFactory extends Factory
{
    protected $model = Event::class;

    public function definition(): array
    {
        return [
            'user_id' => fn () => User::query()->inRandomOrder()->value('id') ?? UserFactory::new()->create()->id,
            'calendar_id' => 1,
            'series_id' => fn () => EventSerie::create()->id,
            'title' => $this->faker->text(40),
            'description' => $this->faker->text(400),
            'start' => $this->faker->time('H:i:s'),
            'event_length' => 3600,
        ];
    }

    public function configure(): static
    {
        return $this->afterCreating(function (Event $event) {
            $event->meta()->save((new EventMeta)->fill([
                'repeat_start' => Carbon::today()->timestamp,
                'repeat_interval' => 0,
                'repeat_end' => null,
            ]));
        });
    }
}
