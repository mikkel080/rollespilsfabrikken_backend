# PHP 8.4 + the extensions this app needs (mirrors production; see CLAUDE.md §5).
FROM php:8.4-cli AS base

COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer

RUN apt-get update && apt-get install -y --no-install-recommends \
        git \
        unzip \
        libfreetype-dev \
        libjpeg62-turbo-dev \
        libpng-dev \
        libzip-dev \
        libmagickwand-dev \
    && pecl install imagick \
    && docker-php-ext-configure gd --with-freetype --with-jpeg \
    && docker-php-ext-install -j"$(nproc)" pdo_mysql gd zip \
    && docker-php-ext-enable imagick \
    && rm -rf /var/lib/apt/lists/* /tmp/pear

WORKDIR /var/www/html

# Application image. Dependencies are installed before the source is copied so the
# vendor layer is cached between code changes.
FROM base AS app

COPY composer.json composer.lock ./
RUN composer install --no-interaction --no-scripts --no-autoloader --prefer-dist

COPY . .
RUN composer dump-autoload --optimize \
    && php artisan package:discover --ansi

# NOTE: APP_KEY comes from .env. Never generate it here: production attachments are
# encrypted with the production key (CLAUDE.md §3).
CMD ["php", "artisan", "serve", "--host=0.0.0.0", "--port=8000"]
