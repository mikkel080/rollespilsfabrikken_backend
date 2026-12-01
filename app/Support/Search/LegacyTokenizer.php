<?php

namespace App\Support\Search;

use TeamTNT\TNTSearch\Tokenizer\AbstractTokenizer;
use TeamTNT\TNTSearch\Tokenizer\TokenizerInterface;

/**
 * The tokenizer of teamtnt/tntsearch v2.3.0 (used in production under Laravel 7).
 *
 * TNTSearch v5's default tokenizer keeps dashes and "@" inside tokens, so "Markdown-prøve"
 * became one token and a search for "Markdown" no longer found it. This splits on anything
 * that is not a letter or digit, exactly like v2.3.0.
 */
class LegacyTokenizer extends AbstractTokenizer implements TokenizerInterface
{
    protected static $pattern = '/[^\p{L}\p{N}]+/u';

    public function tokenize($text, $stopwords = [])
    {
        if (! is_scalar($text)) {
            return [];
        }

        $text = mb_strtolower((string) $text);
        $split = preg_split($this->getPattern(), $text, -1, PREG_SPLIT_NO_EMPTY);

        return array_diff($split, $stopwords);
    }
}
