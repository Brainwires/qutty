FROM denoland/deno:2.2.8
WORKDIR /app
COPY server.ts /app/server.ts
ENV PORT=8789
EXPOSE 8789
USER deno
CMD ["run", "--allow-net", "--allow-env=PORT", "/app/server.ts"]
