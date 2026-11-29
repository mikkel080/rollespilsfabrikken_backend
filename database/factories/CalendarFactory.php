<?php

namespace Database\Factories;

use App\Models\Calendar;
use App\Models\Obj;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * Creating a Calendar makes CalendarObserver add its 5 permission levels.
 *
 * @extends Factory<Calendar>
 */
class CalendarFactory extends Factory
{
    protected $model = Calendar::class;

    public function definition(): array
    {
        return [
            'title' => $this->faker->streetName(),
            'description' => $this->faker->text(200),
            'colour' => $this->faker->hexColor(),
            'obj_id' => fn () => Obj::create(['type' => 'calendar'])->id,
        ];
    }

    /** The legacy factory added one event to each calendar. */
    public function withEvent(): static
    {
        return $this->afterCreating(fn (Calendar $calendar) => EventFactory::new()->create(['calendar_id' => $calendar->id]));
    }
}
