#pragma once

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <thread>
#include <utility>
#include <vector>

namespace vip_wgc {

// Only enabled when the private editor launches the capture executable with
// an inherited output pipe. No external window identifiers leave this process.
inline std::uint64_t CaptureUtcMilliseconds(std::int64_t frame_ticks) {
    LARGE_INTEGER counter{}, frequency{};
    if (frame_ticks <= 0 || !QueryPerformanceFrequency(&frequency) || frequency.QuadPart <= 0 ||
        !QueryPerformanceCounter(&counter)) return 0;
    // Windows Graphics Capture reports SystemRelativeTime in QPC time, in
    // 100-ns ticks. Convert its age before adding the wall-clock correlation.
    const double age_ms = static_cast<double>(counter.QuadPart) * 1000 / frequency.QuadPart -
        static_cast<double>(frame_ticks) / 10000;
    if (age_ms < 0 || age_ms > 5000) return 0;
    FILETIME timestamp{};
    GetSystemTimePreciseAsFileTime(&timestamp);
    ULARGE_INTEGER wall{};
    wall.LowPart = timestamp.dwLowDateTime;
    wall.HighPart = timestamp.dwHighDateTime;
    constexpr std::uint64_t unix_epoch = 116444736000000000ull;
    if (wall.QuadPart <= unix_epoch) return 0;
    const auto utc_ms = (wall.QuadPart - unix_epoch) / 10000;
    const auto elapsed = static_cast<std::uint64_t>(age_ms);
    return utc_ms > elapsed ? utc_ms - elapsed : 0;
}

class EditorStream {
public:
    EditorStream() = default;
    EditorStream(const EditorStream&) = delete;
    EditorStream& operator=(const EditorStream&) = delete;

    void Start(HWND window, UINT disconnected) {
        wchar_t requested[2]{};
        if (GetEnvironmentVariableW(L"MONITORIA_VIP_EDITOR_PIPE", requested, 2) != 1 || requested[0] != L'1') return;
        auto output = GetStdHandle(STD_OUTPUT_HANDLE);
        if (GetFileType(output) != FILE_TYPE_PIPE) return;
        const auto input = GetStdHandle(STD_INPUT_HANDLE);
        const auto control = GetStdHandle(STD_ERROR_HANDLE);
        if (GetFileType(input) == FILE_TYPE_PIPE && GetFileType(control) == FILE_TYPE_PIPE) {
            input_ = input;
            control_ = control;
        }
        writer_ = std::thread([this, output, window, disconnected] { Write(output, window, disconnected); });
    }

    ~EditorStream() {
        if (!writer_.joinable()) return;
        {
            std::lock_guard lock(mutex_);
            stopped_ = true;
        }
        changed_.notify_one();
        const auto thread = static_cast<HANDLE>(writer_.native_handle());
        while (WaitForSingleObject(thread, 100) == WAIT_TIMEOUT) CancelSynchronousIo(thread);
        writer_.join();
    }

    void Clear(bool temporary = false) {
        if (!writer_.joinable()) return;
        {
            std::lock_guard lock(mutex_);
            pending_ = {};
            if (reset_ != 1) reset_ = temporary ? 2 : 1;
        }
        last_frame_ = 0;
        revoked_through_ = sequence_;
        if (!temporary) revoke_notice_ = true;
        changed_.notify_one();
    }

    // The zero request ID is reserved for native notices.
    void ReportGpu(bool warp) {
        if (!control_) return;
        const std::uint32_t notice[]{0, warp ? 2u : 1u};
        if (!WriteAll(control_, notice, sizeof(notice))) control_ = nullptr;
    }

    void ReportInterruption(std::uint32_t reason) {
        if (!control_ || reason < 3 || reason > 7) return;
        const std::uint32_t notice[]{0, reason};
        if (!WriteAll(control_, notice, sizeof(notice))) control_ = nullptr;
    }

    // Called from the window thread after processing pending capture state.
    // A fence request can only be sent by the parent after reading the pixels.
    void CheckAuthorization(bool active) {
        if (!control_) return;
        if (revoke_notice_) {
            const std::uint32_t notice[2]{};
            revoke_notice_ = false;
            if (!WriteAll(control_, notice, sizeof(notice))) { control_ = nullptr; return; }
        }
        DWORD available{};
        if (!PeekNamedPipe(input_, nullptr, 0, nullptr, &available, nullptr)) { control_ = nullptr; return; }
        if (available < 2 * sizeof(std::uint32_t)) return;
        std::uint32_t request[2]{};
        DWORD received{};
        if (!ReadFile(input_, request, sizeof(request), &received, nullptr) || received != sizeof(request) || !request[0]) {
            control_ = nullptr;
            return;
        }
        const auto candidate = request[1];
        const std::uint32_t response[] = {
            request[0], active && candidate > revoked_through_ && candidate <= sequence_ ? candidate : 0
        };
        if (!WriteAll(control_, response, sizeof(response))) control_ = nullptr;
    }

    void Offer(std::vector<std::uint8_t> const& bgra, int width, int height, std::uint64_t now, std::uint64_t captured_at_ms) {
        if (!writer_.joinable() || (last_frame_ && now - last_frame_ < 500)) return;
        wchar_t advanced[2]{};
        const bool high_resolution = GetEnvironmentVariableW(L"MONITORIA_VIP_CAPTURE_4K",advanced,2)==1 && advanced[0]==L'1';
        const double max_width = high_resolution ? 3840.0 : 1920.0;
        const double max_height = high_resolution ? 2160.0 : 1080.0;
        const double ratio = captured_at_ms ? std::min({1.0, max_width / width, max_height / height})
            : std::min({1.0, 960.0 / width, 540.0 / height});
        Packet packet;
        packet.width = static_cast<std::uint32_t>(std::max(1, int(width * ratio)));
        packet.height = static_cast<std::uint32_t>(std::max(1, int(height * ratio)));
        // H.264 uses 4:2:0 for the recording. Preserve preview for tiny
        // windows, but never advertise them as eligible for monitoring.
        if (packet.width > 1 && packet.height > 1) {
            packet.width &= ~1u;
            packet.height &= ~1u;
        } else captured_at_ms = 0;
        packet.captured_at_ms = captured_at_ms;
        if (captured_at_ms) packet.sequence = ++sequence_;
        const auto pitch = static_cast<std::size_t>(width) * 4;
        packet.pixels.resize(static_cast<std::size_t>(packet.width) * packet.height * 4);
        for (std::uint32_t row = 0; row < packet.height; ++row) {
            const auto source = bgra.data() + (std::size_t(row) * height / packet.height) * pitch;
            for (std::uint32_t column = 0; column < packet.width; ++column) {
                auto dest = packet.pixels.data() + (std::size_t(row) * packet.width + column) * 4;
                std::memcpy(dest, source + (std::size_t(column) * width / packet.width) * 4, 4);
            }
        }
        {
            std::lock_guard lock(mutex_);
            if (stopped_) return;
            pending_ = std::move(packet);
        }
        last_frame_ = now;
        changed_.notify_one();
    }

private:
    struct Packet {
        std::uint32_t width{}, height{}, sequence{};
        std::uint64_t captured_at_ms{};
        std::vector<std::uint8_t> pixels;
    };

    static bool WriteAll(HANDLE pipe, const void* data, DWORD size) {
        auto cursor = static_cast<const std::uint8_t*>(data);
        while (size > 0) {
            DWORD written{};
            if (!WriteFile(pipe, cursor, size, &written, nullptr) || !written) return false;
            cursor += written;
            size -= written;
        }
        return true;
    }

    void Write(HANDLE pipe, HWND window, UINT disconnected) {
        for (;;) {
            Packet packet;
            bool heartbeat;
            unsigned reset{};
            {
                std::unique_lock lock(mutex_);
                heartbeat = !changed_.wait_for(lock, std::chrono::seconds(1),
                    [&] { return stopped_ || reset_ || pending_.width; });
                if (stopped_) return;
                if (reset_) { reset = reset_; reset_ = 0; }
                else {
                    packet = std::move(pending_);
                    pending_ = {};
                }
            }
            // MVP1 clears the authorized frame, MVP2 checks the parent on
            // static windows, MVP6 includes sequence and an evidence-sized raster.
            const std::uint32_t header[] = {
                heartbeat ? 0x3250564du : reset == 2 ? 0x3450564du : packet.captured_at_ms ? 0x3650564du : 0x3150564du,
                packet.width, packet.height
            };
            const bool written = WriteAll(pipe, header, static_cast<DWORD>(sizeof(header))) &&
                (!packet.captured_at_ms ||
                    (WriteAll(pipe, &packet.sequence, static_cast<DWORD>(sizeof(packet.sequence))) &&
                     WriteAll(pipe, &packet.captured_at_ms, static_cast<DWORD>(sizeof(packet.captured_at_ms))))) &&
                WriteAll(pipe, packet.pixels.data(), static_cast<DWORD>(packet.pixels.size()));
            if (!written) {
                std::lock_guard lock(mutex_);
                const bool unexpected = !stopped_;
                stopped_ = true;
                pending_ = {};
                if (unexpected) PostMessageW(window, disconnected, 0, 0);
                return;
            }
        }
    }

    std::mutex mutex_;
    std::condition_variable changed_;
    std::thread writer_;
    Packet pending_;
    bool stopped_{};
    unsigned reset_{}; // 1: consent revoked, 2: temporary coverage gap
    std::uint64_t last_frame_{};
    std::uint32_t sequence_{}, revoked_through_{};
    HANDLE input_{}, control_{};
    bool revoke_notice_{};
};

}
