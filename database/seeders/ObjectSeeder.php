<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;

class ObjectSeeder extends Seeder
{
    /**
     * Run the database seeds.
     *
     * @return void
     */
    public function run()
    {
        \Database\Factories\ForumFactory::new()->count(20)->withPost()->create();
        \Database\Factories\CalendarFactory::new()->count(20)->withEvent()->create();
    }
}
