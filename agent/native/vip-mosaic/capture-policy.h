#pragma once

#include <cstdint>

namespace vip_wgc {
constexpr std::uint64_t first_frame_timeout_ms = 12000;
constexpr std::uint64_t pending_copy_timeout_ms = 4000;
constexpr std::uint64_t frame_stream_gap_ms = 12000;

constexpr bool valid_size(int width, int height) {
    return width > 0 && width <= 8192 && height > 0 && height <= 8192 &&
        static_cast<std::int64_t>(width) * height <= 16'777'216;
}

constexpr bool first_frame_expired(bool delivered, std::uint64_t elapsed) {
    return !delivered && elapsed >= first_frame_timeout_ms;
}

struct RetryPolicy {
    unsigned attempts{};
    constexpr unsigned next_delay_ms() {
        constexpr unsigned delays[]{ 500, 1000, 2000 };
        return attempts < 3 ? delays[attempts++] : 0;
    }
    constexpr bool use_warp() const { return attempts >= 2; }
};

// WGC can be quiet on a static window. Probe a silent stream once, while the
// same window stays authorized, and rearm only after actual frames flow again.
struct FrameStreamProbe {
    std::uint64_t last_frame{};
    bool attempted{};

    constexpr void observe(std::uint64_t now) {
        if (last_frame && now - last_frame < frame_stream_gap_ms / 2) attempted = false;
        last_frame = now;
    }

    constexpr bool due(std::uint64_t now) {
        if (!last_frame || attempted || now - last_frame < frame_stream_gap_ms) return false;
        attempted = true;
        return true;
    }
};
}
