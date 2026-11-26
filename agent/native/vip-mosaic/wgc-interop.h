#pragma once

#include <unknwn.h>
#include <d3d11.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>

namespace vip_wgc {
using NativeDxgiAccess = ::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess;
using ProjectedCaptureItem = ::winrt::Windows::Graphics::Capture::GraphicsCaptureItem;
using AbiCaptureFactory = ::IGraphicsCaptureItemInterop;
using ProjectedDevice = ::winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
using ProjectedSurface = ::winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DSurface;

inline ProjectedCaptureItem capture_item_for_window(HWND window) {
    ProjectedCaptureItem item{ nullptr };
    const auto interop = ::winrt::get_activation_factory<ProjectedCaptureItem, AbiCaptureFactory>();
    ::winrt::check_hresult(interop->CreateForWindow(window, ::winrt::guid_of<ProjectedCaptureItem>(), ::winrt::put_abi(item)));
    return item;
}

inline ProjectedDevice project_device(::winrt::com_ptr<::ID3D11Device> const& device) {
    const auto dxgi = device.as<::IDXGIDevice>();
    ::winrt::com_ptr<::IInspectable> inspectable;
    ::winrt::check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.get(), inspectable.put()));
    return inspectable.as<ProjectedDevice>();
}

inline ::winrt::com_ptr<::ID3D11Texture2D> read_texture(ProjectedSurface const& surface) {
    const auto accessor = surface.as<NativeDxgiAccess>();
    ::winrt::com_ptr<::ID3D11Texture2D> texture;
    ::winrt::check_hresult(accessor->GetInterface(__uuidof(::ID3D11Texture2D), texture.put_void()));
    return texture;
}
}
