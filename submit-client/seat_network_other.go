//go:build !linux

package main

func platformSeatNetwork(roomRemote) (*roomSeatNetwork, error) { return nil, nil }

func checkDeploymentReady() error { return nil }
