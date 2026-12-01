<?php

namespace App\Http\Resources\Event;

use App\Http\Resources\Calendar\CalendarWithoutDelete;
use App\Http\Resources\Resource\Resource as ResourceResource;
use App\Http\Resources\User\User as UserResource;
use App\Models\Calendar;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Http\Resources\Json\JsonResource;

class EventCensored extends JsonResource
{
    /**
     * Transform the resource into an array.
     *
     * @param  \Illuminate\Http\Request  $request
     * @return array
     */
    public function toArray($request)
    {
        $event = (new \App\Models\Event)->find($this['id']);
        // Carbon 3 rejects null; a null repeat_end means "never ends". ($end is unused in this resource.)
        $end = $this['repeat_end'] === null ? null : Carbon::createFromTimestamp($this['repeat_end'])->addDays(-1)->format('Y-m-d\TH:i:s.v\Z');
        return [
            'id' => $this['uuid'],
            'start' => $this['start'],
            'end' => $this['end'],
            'user' => new UserResource((new User)->find($this['user_id'])),
            'created_at' => Carbon::parse($this['created_at'])->format('Y-m-d\TH:i:s.v\Z'),
        ];
    }
}
