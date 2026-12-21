fn main() {
    println!("cargo:rerun-if-changed=../../web/dist");
    println!("cargo:rerun-if-changed=migrations");
    std::fs::create_dir_all("../../web/dist").expect("web assets directory");
}
