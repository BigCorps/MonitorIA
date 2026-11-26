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

    void Clear() {
        if (!writer_.joinable()) return;
        {
            std::lock_guard lock(mutex_);
            pending_ = {};
            reset_ = true;
        }
        last_frame_ = 0;
        changed_.notify_one();
    }

    void Offer(std::vector<std::uint8_t> const& bgra, int width, int height, std::uint64_t now) {
        if (!writer_.joinable() || (last_frame_ && now - last_frame_ < 500)) return;
        const double ratio = std::min({1.0, 960.0 / width, 540.0 / height});
        Packet packet;
        packet.width = static_cast<std::uint32_t>(std::max(1, int(width * ratio)));
        packet.height = static_cast<std::uint32_t>(std::max(1, int(height * ratio)));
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
        std::uint32_t width{}, height{};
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
            {
                std::unique_lock lock(mutex_);
                heartbeat = !changed_.wait_for(lock, std::chrono::seconds(1),
                    [&] { return stopped_ || reset_ || pending_.width; });
                if (stopped_) return;
                if (reset_) reset_ = false;
                else {
                    packet = std::move(pending_);
                    pending_ = {};
                }
            }
            // MVP1: width/height and tightly packed BGRA, or zeroes to clear.
            // MVP2 detects a lost parent even while a static window sends no frames.
            const std::uint32_t header[] = { heartbeat ? 0x3250564du : 0x3150564du, packet.width, packet.height };
            if (!WriteAll(pipe, header, static_cast<DWORD>(sizeof(header))) ||
                !WriteAll(pipe, packet.pixels.data(), static_cast<DWORD>(packet.pixels.size()))) {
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
    bool stopped_{}, reset_{};
    std::uint64_t last_frame_{};
};

}
