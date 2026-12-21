FROM eclipse-temurin:21-jre

ENV JAVA_TOOL_OPTIONS="-Djava.net.preferIPv4Stack=true"

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates python3 python3-pip \
    && rm -rf /var/lib/apt/lists/*

# yt-dlp unlocks thousands of extra sites (Bandcamp, Twitch, Vimeo, radio streams, ...).
RUN pip3 install --no-cache-dir --break-system-packages yt-dlp

WORKDIR /opt/lavalink

ARG LAVALINK_VERSION=4.3.0
ARG YOUTUBE_PLUGIN_VERSION=1.18.2
ARG LAVASRC_VERSION=4.8.3

RUN curl -fsSL -o Lavalink.jar \
      "https://github.com/lavalink-devs/Lavalink/releases/download/${LAVALINK_VERSION}/Lavalink.jar" \
    && mkdir -p plugins \
    && curl -fsSL -o "plugins/youtube-plugin-${YOUTUBE_PLUGIN_VERSION}.jar" \
      "https://github.com/lavalink-devs/youtube-source/releases/download/${YOUTUBE_PLUGIN_VERSION}/youtube-plugin-${YOUTUBE_PLUGIN_VERSION}.jar" \
    && curl -fsSL -o "plugins/lavasrc-plugin-${LAVASRC_VERSION}.jar" \
      "https://github.com/topi314/LavaSrc/releases/download/${LAVASRC_VERSION}/lavasrc-plugin-${LAVASRC_VERSION}.jar"

COPY application.yml ./application.yml

EXPOSE 2333

ENTRYPOINT ["java", "-Xms128m", "-Xmx768m", "-jar", "Lavalink.jar"]
