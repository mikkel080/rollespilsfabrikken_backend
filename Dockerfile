FROM php:7.4-cli

COPY --from=composer:latest /usr/bin/composer /usr/local/bin/composer

# php:7.4 images are Debian 11 (bullseye), which has been moved to archive.debian.org.
# Needed only to rebuild the legacy stack for the Phase 0 golden master; Phase 1 replaces this file.
RUN sed -i -e 's|deb.debian.org/debian-security|archive.debian.org/debian-security|g' \
           -e 's|deb.debian.org/debian|archive.debian.org/debian|g' \
           -e '/bullseye-updates/d' /etc/apt/sources.list \
    && echo 'Acquire::Check-Valid-Until "false";' > /etc/apt/apt.conf.d/99archive

RUN apt-get update && apt-get install -y \
    git \
    unzip \
    curl \
    default-mysql-client \
    libfreetype-dev \
    libjpeg62-turbo-dev \
    libzip-dev \
    libpng-dev \
    libmagickwand-dev \
    && pecl install imagick-3.7.0 \
    && docker-php-source extract \
	&& docker-php-ext-configure gd --with-freetype --with-jpeg \
    && docker-php-ext-install zip pdo pdo_mysql gd \
    && docker-php-ext-enable imagick \
	&& docker-php-source delete

COPY . /var/www/html

WORKDIR /var/www/html

RUN composer install
RUN php artisan key:generate

CMD ["php", "artisan", "serve", "--host=0.0.0.0", "--port=8000"]
