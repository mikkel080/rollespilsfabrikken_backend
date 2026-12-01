<?php

/*
 * laravolt/avatar v7 config with the values used since Laravel 7.
 * New in v7: cache, responsive, rtl (cache disabled: avatars are generated once at signup and stored).
 */
return [
    'driver' => env('IMAGE_DRIVER', 'imagick'),

    'cache' => [
        'enabled' => false,
        'key_prefix' => 'avatar_',
        'duration' => 86400,
    ],

    'generator' => \Laravolt\Avatar\Generator\DefaultGenerator::class,

    'ascii' => false,

    'shape' => 'circle',

    'width' => 100,

    'height' => 100,

    'responsive' => false,

    'chars' => 2,

    'fontSize' => 48,

    'uppercase' => false,

    'rtl' => false,

    // Decision 6: this used to be __DIR__ . '../../public/...' (missing "/"), which never existed,
    // so avatars fell back to the default font. New avatars now use Source Sans Pro as intended.
    'fonts' => [base_path('public/fonts/SourceSansPro/SourceSansPro-Regular.ttf')],

    'foregrounds' => [
        '#FFFFFF',
    ],

    'backgrounds' => [
        '#51C114',
        '#06bee1',
        '#01015e',
        '#76034b',
        '#da4e52',
    ],

    'border' => [
        'size' => 0,
        'color' => 'background',
        'radius' => 0,
    ],

    'theme' => ['forum'],

    'themes' => [
        'forum' => [
            'backgrounds' => [
                '#51C114',
                '#06bee1',
                '#01015e',
                '#76034b',
                '#da4e52',
            ],
            'foregrounds' => [
                '#FFFFFF',
            ],
        ],
        'grayscale-light' => [
            'backgrounds' => ['#edf2f7', '#e2e8f0', '#cbd5e0'],
            'foregrounds' => ['#a0aec0'],
        ],
        'grayscale-dark' => [
            'backgrounds' => ['#2d3748', '#4a5568', '#718096'],
            'foregrounds' => ['#e2e8f0'],
        ],
        'colorful' => [
            'backgrounds' => [
                '#f44336', '#E91E63', '#9C27B0', '#673AB7', '#3F51B5', '#2196F3', '#03A9F4', '#00BCD4',
                '#009688', '#4CAF50', '#8BC34A', '#CDDC39', '#FFC107', '#FF9800', '#FF5722',
            ],
            'foregrounds' => ['#FFFFFF'],
        ],
        'pastel' => [
            'backgrounds' => [
                '#ef9a9a', '#F48FB1', '#CE93D8', '#B39DDB', '#9FA8DA', '#90CAF9', '#81D4FA',
                '#80DEEA', '#80CBC4', '#A5D6A7', '#E6EE9C', '#FFAB91', '#FFCCBC', '#D7CCC8',
            ],
            'foregrounds' => ['#FFF'],
        ],
    ],
];
