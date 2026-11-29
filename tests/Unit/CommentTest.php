<?php

namespace Tests\Unit;

use Database\Factories\ForumFactory;
use Database\Factories\PostFactory;
use Database\Factories\UserFactory;

use App\Models\Forum;
use App\Models\Post;
use App\Models\User;
use Tests\Helpers\TestHelper;
use Tests\TestCase;

class CommentTest extends TestCase
{
    /**
     * A basic unit test example.
     *
     * @return void
     */
    public function testCreateCommentWithMiddleware()
    {
        $data = [
            'body'  => '# Comment body\n## This\n### Is\nFor\n- Unit\n- Testing'
        ];

        $forum = ForumFactory::new()->withPost()->create();
        $post  = PostFactory::new()->withComment()->create(['forum_id' => $forum['id']]);

        $this
            ->json('POST', '/api/forum/' . $forum['uuid'] . '/post/' . $post['uuid'] . '/comment', $data)
            ->assertStatus(401)
            ->assertJson(['message' => 'Unauthenticated.']);
    }

    public function  testCreateCommentWithoutRoles() {
        $data = [
            'body'  => '# Comment body\n## This\n### Is\nFor\n- Unit\n- Testing'
        ];

        $forum = ForumFactory::new()->withPost()->create();
        $post  = PostFactory::new()->withComment()->create(['forum_id' => $forum['id']]);
        $user = UserFactory::new()->create();

        $this
            ->actingAs($user, 'sanctum')
            ->json('POST', '/api/forum/' . $forum['uuid'] . '/post/' . $post['uuid'] . '/comment', $data)
            ->assertStatus(403)
            ->assertJson(['message' => 'You do not have the rights to perform this action']);
    }

    public function testCreateCommentWithRoles() {
        $data = [
            'body'  => '# Comment body\n## This\n### Is\nFor\n- Unit\n- Testing'
        ];

        $forum = ForumFactory::new()->withPost()->create();
        $post  = PostFactory::new()->withComment()->create(['forum_id' => $forum['id']]);
        $user = UserFactory::new()->create();

        (new TestHelper())->giveUserPermission($user, $forum['obj_id'], 3);

        $this
            ->actingAs($user, 'sanctum')
            ->json('POST', '/api/forum/' . $forum['uuid'] . '/post/' . $post['uuid'] . '/comment', $data)
            ->assertStatus(201)
            ->assertJson([
                'message' => 'success',
                'comment' => [
                    'body' => $data['body'],
                    'user_id' => $user['uuid'],
                ]
            ]);
    }

    public function  testCreateSubCommentWithRoles() {
        $forum = ForumFactory::new()->withPost()->create();
        $post  = PostFactory::new()->withComment()->create(['forum_id' => $forum['id']]);
        $comment = $post->comments()->first();

        $data = [
            'body'  => '# Comment body\n## This\n### Is\nFor\n- Unit\n- Testing',
            'parent_id' => $comment['uuid'],
        ];

        $user = UserFactory::new()->create();

        (new TestHelper())->giveUserPermission($user, $forum['obj_id'], 3);

        $this
            ->actingAs($user, 'sanctum')
            ->json('POST', '/api/forum/' . $forum['uuid'] . '/post/' . $post['uuid'] . '/comment', $data)
            ->assertStatus(201)
            ->assertJson([
                'message' => 'success',
                'comment' => [
                    'body' => $data['body'],
                    'parent_id' => $data['parent_id'],
                    'user_id' => $user['uuid'],
                ]
            ]);
    }

    public function  testCreateCommentAsAdmin() {
        $data = [
            'body'  => '# Comment body\n## This\n### Is\nFor\n- Unit\n- Testing'
        ];

        $forum = ForumFactory::new()->withPost()->create();
        $post  = PostFactory::new()->withComment()->create(['forum_id' => $forum['id']]);
        $user = UserFactory::new()->create();

        $user['super_user'] = 1;
        $user->save();

        $this
            ->actingAs($user, 'sanctum')
            ->json('POST', '/api/forum/' . $forum['uuid'] . '/post/' . $post['uuid'] . '/comment', $data)
            ->assertStatus(201)
            ->assertJson([
                'message' => 'success',
                'comment' => [
                    'body' => $data['body'],
                    'user_id' => $user['uuid'],
                ]
            ]);
    }

    public function testGetAllComments() {
        $forum = ForumFactory::new()->withPost()->create();
        $post  = PostFactory::new()->withComment()->create(['forum_id' => $forum['id']]);
        $user = UserFactory::new()->create();

        (new TestHelper())->giveUserPermission($user, $forum['obj_id'], 2);

        $this
            ->actingAs($user, 'sanctum')
            ->json('GET', '/api/forum/' . $forum['uuid'] . '/post/' . $post['uuid'] . '/comment')
            ->assertStatus(200)
            ->assertJson([
                'message' => 'success',
            ]);
    }

    public function testUpdateCommentAsOwner() {
        $data = [
            'body'  => '# Updated comment body\n## This\n### Is\nFor\n- Unit\n- Testing'
        ];

        $forum = ForumFactory::new()->withPost()->create();
        $user = UserFactory::new()->create();
        $post  = PostFactory::new()->withComment()->create(['forum_id' => $forum['id']]);

        $comment = $post->comments()->first();
        $comment->user_id = $user['id'];
        $comment->save();

        (new TestHelper())->giveUserPermission($user, $forum['obj_id'], 2);

        $post = $this
            ->actingAs($user, 'sanctum')
            ->json('GET', '/api/forum/' . $forum['uuid'] . '/post')
            ->assertStatus(200)
            ->decodeResponseJson()['data']['posts'][1];

        $this
            ->actingAs($user, 'sanctum')
            ->json('PATCH', '/api/forum/' . $forum['uuid'] . '/post/' . $post['id'] . '/comment/' . $comment['uuid'], $data)
            ->assertStatus(200)
            ->assertJson([
                'message' => 'success',
                'comment' => [
                    'body' => $data['body'],
                    'user_id' => $user['uuid'],
                ]
            ]);
    }

    public function testDeleteCommentAsOwner() {
        $forum = ForumFactory::new()->withPost()->create();
        $user = UserFactory::new()->create();
        $post  = PostFactory::new()->withComment()->create(['forum_id' => $forum['id']]);
        $comment = $post->comments()->first();
        $comment->user_id = $user['id'];
        $comment->save();

        //(new TestHelper())->giveUserPermission($user, $forum['obj_id'], 2);

        $this
            ->actingAs($user, 'sanctum')
            ->json('DELETE', '/api/forum/' . $forum['uuid'] . '/post/' . $post['uuid'] . '/comment/' . $comment['uuid'])
            ->assertStatus(200)
            ->assertJson([
                'message' => 'success',
            ]);
    }

    public function testDeleteCommentAsModerator() {
        $forum = ForumFactory::new()->withPost()->create();
        $user = UserFactory::new()->create();
        $post  = PostFactory::new()->withComment()->create(['forum_id' => $forum['id']]);
        $comment = $post->comments()->first();

        (new TestHelper())->giveUserPermission($user, $forum['obj_id'], 5);

        $this
            ->actingAs($user, 'sanctum')
            ->json('DELETE', '/api/forum/' . $forum['uuid'] . '/post/' . $post['uuid'] . '/comment/' . $comment['uuid'])
            ->assertStatus(200)
            ->assertJson([
                'message' => 'success',
            ]);
    }
}
