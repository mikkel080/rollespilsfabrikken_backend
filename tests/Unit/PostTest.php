<?php

namespace Tests\Unit;

use Database\Factories\ForumFactory;
use Database\Factories\UserFactory;

use App\Models\Forum;
use App\Models\Post;
use App\Models\User;
use Tests\Helpers\TestHelper;
use Tests\TestCase;

class PostTest extends TestCase
{
    /**
     * A basic unit test example.
     *
     * @return void
     */
    public function testCreatePostWithMiddleware()
    {
        $data = [
            'title' => 'Post title for unit',
	        'body'  => '# Post body\n## This\n### Is\nFor\n- Unit\n- Testing'
        ];

        $forum = ForumFactory::new()->withPost()->create();

        $this
            ->json('POST', '/api/forum/' . $forum['uuid'] . '/post', $data)
            ->assertStatus(401)
            ->assertJson(['message' => 'Unauthenticated.']);
    }

    public function  testCreatePostWithoutRoles() {
        $data = [
            'title' => 'Post title for unit',
            'body'  => '# Post body\n## This\n### Is\nFor\n- Unit\n- Testing'
        ];

        $forum = ForumFactory::new()->withPost()->create();
        $user = UserFactory::new()->create();

        $this
            ->actingAs($user, 'sanctum')
            ->json('POST', '/api/forum/' . $forum['uuid'] . '/post', $data)
            ->assertStatus(403)
            ->assertJson(['message' => 'You do not have the rights to perform this action']);
    }

    public function  testCreatePostWithRoles() {
        $data = [
            'title' => 'Post title for unit',
            'body'  => '# Post body\n## This\n### Is\nFor\n- Unit\n- Testing'
        ];

        $forum = ForumFactory::new()->withPost()->create();
        $user = UserFactory::new()->create();

        (new TestHelper())->giveUserPermission($user, $forum['obj_id'], 4);

        $this
            ->actingAs($user, 'sanctum')
            ->json('POST', '/api/forum/' . $forum['uuid'] . '/post', $data)
            ->assertStatus(201)
            ->assertJson([
                'message' => 'success',
                'post' => [
                    'title' => $data['title'],
                    'body' => $data['body'],
                    'user_id' => $user['uuid'],
                ]
            ])
            ->assertJsonStructure(
                [
                    'message',
                    'post' => [
                        'id',
                        'user_id',
                        'title',
                        'body',
                        'created_at',
                        'updated_at',
                        'permissions' => [
                            'can_update',
                            'can_delete',
                            'can_add_comments'
                        ]
                    ]
                ]
            );
    }

    public function  testCreatePostAsAdmin() {
        $data = [
            'title' => 'Post title for unit',
            'body'  => '# Post body\n## This\n### Is\nFor\n- Unit\n- Testing'
        ];

        $forum = ForumFactory::new()->withPost()->create();
        $user = UserFactory::new()->create();

        $user['super_user'] = 1;
        $user->save();

        $this
            ->actingAs($user, 'sanctum')
            ->json('POST', '/api/forum/' . $forum['uuid'] . '/post', $data)
            ->assertStatus(201)
            ->assertJson([
                'message' => 'success',
                'post' => [
                    'title' => $data['title'],
                    'body' => $data['body'],
                    'user_id' => $user['uuid'],
                ]
            ])
            ->assertJsonStructure(
                [
                    'message',
                    'post' => [
                        'id',
                        'user_id',
                        'title',
                        'body',
                        'created_at',
                        'updated_at',
                        'permissions' => [
                            'can_update',
                            'can_delete',
                            'can_add_comments'
                        ]
                    ]
                ]
            );
    }

    public function testGetAllPosts() {
        $forum = ForumFactory::new()->withPost()->create();
        $user = UserFactory::new()->create();

        (new TestHelper())->giveUserPermission($user, $forum['obj_id'], 2);

        $this
            ->actingAs($user, 'sanctum')
            ->json('GET', '/api/forum/' . $forum['uuid'] . '/post')
            ->assertStatus(200)
            ->assertJson([
            'message' => 'success',
            ])
            ->assertJsonStructure(
                [
                    'message',
                    'data' => [
                        'posts' => [
                            [
                                'id',
                                'user' => [
                                    'id',
                                    'username',
                                    'avatar_url',
                                    'created_at'
                                ],
                                'title',
                                'created_at',
                                'updated_at',
                                'permissions' => [
                                    'can_update',
                                    'can_delete',
                                    'can_add_comments'
                                ]
                            ]
                        ],
                        'links' => [
                            'first_page',
                            'last_page',
                            'prev_page',
                            'next_page'
                        ],
                        'meta' => [
                            'current_page',
                            'first_item',
                            'last_item',
                            'per_page',
                            'total',
                        ]
                    ]
                ]
            );
    }

    public function testUpdatePostAsOwner() {
        $data = [
            'title' => 'Updated post title for unit',
            'body'  => '# Updated post body\n## This\n### Is\nFor\n- Unit\n- Testing'
        ];

        $forum = ForumFactory::new()->withPost()->create();
        $user = UserFactory::new()->create();

        $post = (new Post)
            ->fill(['title' => 'hello', 'body' => 'hello again'])
            ->user()
            ->associate($user);
        $forum->posts()->save($post);

        (new TestHelper())->giveUserPermission($user, $forum['obj_id'], 2);

        $post = $this
            ->actingAs($user, 'sanctum')
            ->json('GET', '/api/forum/' . $forum['uuid'] . '/post')
            ->assertStatus(200)
            ->decodeResponseJson()['data']['posts'][1];

        $this
            ->actingAs($user, 'sanctum')
            ->json('PATCH', '/api/forum/' . $forum['uuid'] . '/post/' . $post['id'], $data)
            ->assertStatus(200)
            ->assertJson([
                'message' => 'success',
                'post' => [
                    'title' => $data['title'],
                    'body' => $data['body'],
                    'user_id' => $user['uuid'],
                ]
            ])
            ->assertJsonStructure(
                [
                    'message',
                    'post' => [
                        'id',
                        'user_id',
                        'title',
                        'body',
                        'created_at',
                        'updated_at',
                        'permissions' => [
                            'can_update',
                            'can_delete',
                            'can_add_comments'
                        ]
                    ]
                ]
            );
    }

    public function testDeletePostAsOwner() {
        $forum = ForumFactory::new()->withPost()->create();
        $user = UserFactory::new()->create();

        $post = (new Post)
            ->fill(['title' => 'hello', 'body' => 'hello again'])
            ->user()
            ->associate($user);
        $forum->posts()->save($post);

        (new TestHelper())->giveUserPermission($user, $forum['obj_id'], 2);

        $post = $this
            ->actingAs($user, 'sanctum')
            ->json('GET', '/api/forum/' . $forum['uuid'] . '/post')
            ->assertStatus(200)
            ->decodeResponseJson()['data']['posts'][1];

        $this
            ->actingAs($user, 'sanctum')
            ->json('DELETE', '/api/forum/' . $forum['uuid'] . '/post/' . $post['id'])
            ->assertStatus(200)
            ->assertJson([
                'message' => 'success',
            ]);
    }

    public function testDeletePostAsModerator() {
        $forum = ForumFactory::new()->withPost()->create();
        $user = UserFactory::new()->create();

        $post = (new Post)
            ->fill(['title' => 'hello', 'body' => 'hello again'])
            ->user()
            ->associate($user);
        $forum->posts()->save($post);

        (new TestHelper())->giveUserPermission($user, $forum['obj_id'], 5);

        $post = $this
            ->actingAs($user, 'sanctum')
            ->json('GET', '/api/forum/' . $forum['uuid'] . '/post')
            ->assertStatus(200)
            ->decodeResponseJson()['data']['posts'][1];

        $this
            ->actingAs($user, 'sanctum')
            ->json('DELETE', '/api/forum/' . $forum['uuid'] . '/post/' . $post['id'])
            ->assertStatus(200)
            ->assertJson([
                'message' => 'success',
            ]);
    }
}
