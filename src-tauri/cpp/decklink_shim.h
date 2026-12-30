// Minimal C interface around the Blackmagic DeckLink SDK, called from Rust.
#pragma once
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Called for every captured frame. `data` points to v210 (10-bit YUV 4:2:2)
// and is only valid during the call. When `no_signal` is 1, data is NULL.
// `audio` holds the embedded audio of the frame: `audio_frames` sample frames of
// `audio_channels` interleaved 32-bit samples at 48 kHz (NULL when there is none).
// `data` can be NULL with audio present when the card delivers audio on its own.
typedef void (*dl_frame_cb)(void* user, const uint8_t* data, int32_t width, int32_t height,
                            int32_t row_bytes, int32_t no_signal, const int32_t* audio,
                            int32_t audio_frames, int32_t audio_channels);

// Called when the card detects a (new) input format.
// bit_depth is 8/10/12, or 0 when unknown. is_rgb is 1 for RGB 4:4:4 sources.
typedef void (*dl_format_cb)(void* user, const char* mode_name, double fps, int32_t bit_depth,
                             int32_t is_rgb);

// Number of DeckLink devices that have a capture input.
int32_t dl_device_count(void);

// Checks whether the Desktop Video driver can be reached and writes a short
// UTF-8 report to `buf`: the driver version, or why it could not be reached.
// Returns the number of devices (with or without a capture input), or -1 when
// the driver could not be reached at all.
int32_t dl_probe(char* buf, int32_t buf_len);

// UTF-8 display name of capture device `index`. Returns 0 on success.
int32_t dl_device_name(int32_t index, char* buf, int32_t buf_len);

// connection: 0 = leave as configured in Desktop Video Setup, 1 = SDI, 2 = HDMI.
// Returns a session handle, or NULL with a message in `err`.
void* dl_open(int32_t index, int32_t connection, dl_frame_cb on_frame, dl_format_cb on_format,
              void* user, char* err, int32_t err_len);

// Stops capture. After this returns no callbacks will be made.
void dl_close(void* session);

#ifdef __cplusplus
}
#endif
