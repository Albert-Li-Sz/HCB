FROM --platform=$BUILDPLATFORM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY main.go web.go admin.go admission.go metrics.go destination.go admin.html admin.css admin.js status.html relay-status.js pair.go rtc.go storage.go playback.go ./
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -mod=readonly -trimpath -ldflags="-s -w" -o /out/hydro-video-relay .

FROM alpine:3.22
RUN apk add --no-cache ca-certificates rclone \
    && addgroup -g 10001 relay && adduser -D -u 10001 -G relay relay \
    && mkdir /recordings && chown relay:relay /recordings
COPY --from=build /out/hydro-video-relay /usr/local/bin/
COPY THIRD_PARTY.txt /usr/share/doc/hydro-video-relay/THIRD_PARTY.txt
USER 10001:10001
ENV HCB_RELAY_DIR=/recordings HCB_RELAY_ADDR=0.0.0.0:8189
VOLUME /recordings
EXPOSE 8189/tcp 8190/udp
HEALTHCHECK --interval=15s --timeout=3s CMD wget -q -O /dev/null http://127.0.0.1:8189/healthz || exit 1
ENTRYPOINT ["/usr/local/bin/hydro-video-relay"]
