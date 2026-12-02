# Sentinel QA: one image with the ASP.NET Core website/API, the Python Selenium
# runner and headless Chromium. SQL Server runs as a separate container
# (see docker-compose.yml).

# ---------- build the .NET app
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS build
WORKDIR /src
COPY api/Sentinel.Api.csproj api/
RUN dotnet restore api/Sentinel.Api.csproj
COPY api/ api/
COPY database/ database/
RUN rm -rf api/wwwroot/screenshots \
 && dotnet publish api/Sentinel.Api.csproj -c Release -o /out --no-restore

# ---------- runtime: .NET + Python + Chromium
FROM mcr.microsoft.com/dotnet/aspnet:8.0
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip chromium chromium-driver fonts-liberation \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY runner/requirements.txt runner/requirements.txt
RUN pip3 install --no-cache-dir --break-system-packages -r runner/requirements.txt
COPY runner/sentinel runner/sentinel
COPY --from=build /out/ ./
RUN mkdir -p /app/wwwroot/screenshots && chown -R $APP_UID /app/wwwroot/screenshots

ENV Urls=http://+:8080 \
    Runner__Python=python3 \
    Runner__WorkingDirectory=/app/runner \
    SENTINEL_CHROME_BINARY=/usr/bin/chromium \
    SENTINEL_CHROMEDRIVER=/usr/bin/chromedriver \
    PYTHONDONTWRITEBYTECODE=1

# Run as the image's non-root "app" user.
USER $APP_UID
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://localhost:8080/api/stats', timeout=4)" || exit 1
ENTRYPOINT ["dotnet", "Sentinel.Api.dll"]
