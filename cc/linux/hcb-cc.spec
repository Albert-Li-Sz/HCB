# The binaries are already built. Stripping the one-file renderer would remove
# its embedded archive. Leave ELF dependency discovery enabled.
%global debug_package %{nil}
%global __os_install_post %{nil}
%global _build_id_links none
%global _binary_payload w3.xzdio

Name: hcb-cc
Version: %{hcb_version}
Release: 1
Summary: HCB Contest Center for Hydro participants
License: MIT
URL: https://github.com/%{hcb_repo}
Recommends: /usr/bin/pkexec
Requires: glibc >= 2.39, gtk4 >= 4.14, webkitgtk6.0
Requires: xdg-utils, ca-certificates, google-noto-sans-cjk-vf-fonts

%description
Hydro contest client with a scoped code editor, statements and submissions.

%install
mkdir -p "%{buildroot}"
cp -a "$HCB_PACKAGE_DIR/usr" "%{buildroot}/"

%files
%defattr(-,root,root,-)
/usr/bin/hcb-cc
/usr/lib/org.hcb.contest-center
/usr/share/doc/hcb-cc
/usr/share/icons/hicolor/1024x1024/apps/org.hcb.contest-center.png
/usr/share/applications/org.hcb.contest-center.desktop
