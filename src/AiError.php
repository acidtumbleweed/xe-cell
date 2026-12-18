<?php

namespace App;

use XeAgent\Client\XeAgentError;

/** What the page shows when asking the assistant fails: a message for the person, an HTTP status and xe-agent's type. */
final class AiError extends \RuntimeException
{
    public function __construct(string $message, public readonly int $status = 422, public readonly string $type = 'error')
    {
        parent::__construct($message);
    }

    /** xe-agent's errors in the person's words. */
    public static function From(XeAgentError $e): self
    {
        $when = $e->resetsAt ? " It has room again at {$e->resetsAt}." : '';
        return match ($e->type) {
            'pending' => new self('xe-agent hasn’t allowed xe-cell yet: open xe-agent and allow it, then ask again.', 403, $e->type),
            'blocked' => new self('xe-agent has blocked xe-cell. You can allow it again in xe-agent.', 403, $e->type),
            'rejected' => new self('You said no to that request in xe-agent.', 403, $e->type),
            'not_confirmed' => new self('xe-agent asked you first and nobody answered in time.', 408, $e->type),
            'app_limit' => new self('xe-cell has used what xe-agent allows it today.' . $when, 429, $e->type),
            'no_capacity' => new self('No agent in xe-agent has room for this right now.' . $when, 503, $e->type),
            'unavailable' => new self('xe-agent isn’t answering: is it still running?', 503, $e->type),
            'provider_error' => new self('The AI provider failed: ' . $e->getMessage(), 502, $e->type),
            default => new self($e->getMessage(), 422, $e->type),
        };
    }
}
