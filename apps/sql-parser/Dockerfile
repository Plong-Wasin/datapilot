FROM mcr.microsoft.com/dotnet/sdk:10.0-alpine AS restore
WORKDIR /app
COPY src/SqlParser.csproj src/packages.lock.json src/
RUN dotnet restore src/SqlParser.csproj --locked-mode
COPY tests/SqlParser.Tests.csproj tests/packages.lock.json tests/
RUN dotnet restore tests/SqlParser.Tests.csproj --locked-mode
COPY . .

FROM restore AS test
RUN dotnet test tests/SqlParser.Tests.csproj --no-restore

FROM restore AS publish
RUN dotnet publish src/SqlParser.csproj -c Release --no-restore -o /out

FROM mcr.microsoft.com/dotnet/aspnet:10.0-alpine
WORKDIR /app
COPY --from=publish /out .
USER $APP_UID
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --retries=10 CMD wget -q -O /dev/null http://127.0.0.1:8080/health
ENTRYPOINT ["dotnet", "SqlParser.dll"]
