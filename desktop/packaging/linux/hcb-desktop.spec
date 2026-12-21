# The binaries are already built. Stripping the one-file renderer would remove
# its embedded archive. Leave ELF dependency discovery enabled.
%global debug_package %{nil}
%global __os_install_post %{nil}
%global _build_id_links none
%global _binary_payload w3.xzdio

Name: hcb-desktop
Version: %{hcb_version}
Release: 1
Summary: HCB Desktop competition workstation
License: MIT
URL: https://github.com/%{hcb_repo}
Recommends: /usr/bin/pkexec
Requires: glibc >= 2.39, gtk4 >= 4.14, webkitgtk6.0
Requires: cups-client, xdg-utils, dbus-daemon, gnome-keyring, ca-certificates
Requires: gstreamer1-plugins-good, gstreamer1-plugins-bad-free, /usr/bin/ffmpeg
Requires: google-noto-sans-cjk-vf-fonts

%description
Native competition operations, multi-display output and video, with
a local CUPS print service and Reaction renderer.

%install
mkdir -p "%{buildroot}"
cp -a "$HCB_PACKAGE_DIR/usr" "%{buildroot}/"

%files
%defattr(-,root,root,-)
/usr/bin/hcb-desktop
/usr/lib/org.hcb.desktop
/usr/share/doc/hcb-desktop
/usr/share/icons/hicolor/1024x1024/apps/org.hcb.desktop.png
/usr/share/applications/org.hcb.desktop.desktop
