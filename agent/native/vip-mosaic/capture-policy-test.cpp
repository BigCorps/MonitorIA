#include "capture-policy.h"

static_assert(vip_wgc::valid_size(2560, 1440));
static_assert(vip_wgc::valid_size(3840, 2160));
static_assert(vip_wgc::valid_size(4096, 4096));
static_assert(!vip_wgc::valid_size(0, 1080));
static_assert(!vip_wgc::valid_size(-1, 1080));
static_assert(!vip_wgc::valid_size(8193, 1));
static_assert(!vip_wgc::valid_size(100000, 100000));
static_assert(!vip_wgc::valid_size(7680, 4320));
static_assert(!vip_wgc::first_frame_expired(false, 11999));
static_assert(vip_wgc::first_frame_expired(false, 12000));
static_assert(!vip_wgc::first_frame_expired(true, 10000000));

constexpr bool retry_sequence() {
    vip_wgc::RetryPolicy policy{};
    return !policy.use_warp() && policy.next_delay_ms() == 500 &&
        !policy.use_warp() && policy.next_delay_ms() == 1000 && policy.use_warp() &&
        policy.next_delay_ms() == 2000 && policy.next_delay_ms() == 0 &&
        policy.next_delay_ms() == 0 && policy.attempts == 3;
}

static_assert(retry_sequence());
int main() { return 0; }
